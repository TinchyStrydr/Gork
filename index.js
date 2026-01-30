const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const fs = require('fs');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const { Writable } = require('stream');

const { prefix } = JSON.parse(fs.readFileSync('./config.json'));
require('dotenv').config();
const { getBalance, createHit, createSurveyHit, getHIT, getAssignments, approveAssignment } = require('./mturk.js');
const { generateSurvey, summarizeResults, rankQuestionImportance } = require('./deepseek.js');

const activeHITs = new Map();
const POLLING_INTERVAL = 60000; // 1 minute

// Flag to prevent multiple restarts in a short time
let isRestarting = false;

const logInspectorStream = new Writable({
    write(chunk, encoding, callback) {
        const logLine = chunk.toString();
        const isFatalError = logLine.includes('Bad MAC') || logLine.includes('No session record') || logLine.includes('transaction failed, rolling back');

        if (isFatalError && !isRestarting) {
            isRestarting = true;
            console.error('[FATAL SESSION ERROR] Detected unrecoverable session error. Deleting session data and exiting.');
            
            if (fs.existsSync('./auth_info_baileys')) {
                try {
                    fs.rmSync('./auth_info_baileys', { recursive: true, force: true });
                    console.log('[FATAL SESSION ERROR] Session data deleted successfully.');
                } catch (err) {
                    console.error('[FATAL SESSION ERROR] Failed to delete session data:', err);
                }
            }
            // Exit the process. A process manager (like pm2) should restart it.
            process.exit(1);
        }

        // Write the log to the original destination (stdout)
        process.stdout.write(chunk);
        callback();
    }
});

const logger = pino({ level: 'warn' }, logInspectorStream);

async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
    const sock = makeWASocket({
        auth: state,
        logger: logger,
    });

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            qrcode.generate(qr, { small: true });
            console.log('Scan the QR code above to log in!');
        }
        if (connection === 'close') {
            const statusCode = (lastDisconnect.error instanceof Boom)?.output?.statusCode;
            // Reconnect on all close events, except for explicit logouts
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log('connection closed due to ', lastDisconnect.error, ', reconnecting ', shouldReconnect);

            if (shouldReconnect) {
                connectToWhatsApp();
            }
        } else if (connection === 'open') {
            console.log('opened connection');
            setInterval(() => pollHITs(sock), POLLING_INTERVAL);
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async m => {
        const msg = m.messages[0];
        if (!msg.message) return;

        const messageText = msg.message.conversation || msg.message.extendedTextMessage?.text;
        if (!messageText || !messageText.startsWith(prefix)) return;
        
        const from = msg.key.remoteJid;
        const args = messageText.slice(prefix.length).trim().split(/ +/);
        const command = args.shift().toLowerCase();

        const reply = (text) => {
            sock.sendMessage(from, { text: text });
        };

        if (command === 'ping') {
            reply('pong');
        } else if (command === 'mturk-balance') {
            try {
                const balance = await getBalance();
                reply(`Available Balance: ${balance}`);
            } catch (error) {
                reply("Error getting MTurk balance. Check the logs for more details.");
            }
        } else if (command === 'ask') {
            const questionAsPrompt = args.join(' ');
            if (!questionAsPrompt) {
                return reply('Please provide a question to ask.');
            }

            try {
                reply('Thinking about how to best answer your question... this may take a moment.');
                const surveyHtml = await generateSurvey(questionAsPrompt);
                const hitId = await createSurveyHit(questionAsPrompt, surveyHtml);
                const hit = await getHIT(hitId);
                activeHITs.set(hitId, {
                    chatId: from,
                    maxAssignments: hit.HIT.MaxAssignments,
                    question: questionAsPrompt,
                    isSurvey: true // Route to survey-style result processing
                });
                reply(`I've created a survey to answer your question. HIT ID: ${hitId}. I will post the results when they are ready.`);
            } catch (error) {
                console.error(error);
                reply("Sorry, I encountered an error trying to create a survey for your question. Please check the logs.");
            }
        } else if (command === 'survey') {
            const prompt = args.join(' ');
            if (!prompt) {
                return reply('Please provide a prompt for the survey.');
            }

            try {
                reply('Generating survey... this may take a moment.');
                const surveyHtml = await generateSurvey(prompt);
                const hitId = await createSurveyHit(prompt, surveyHtml);
                const hit = await getHIT(hitId);
                activeHITs.set(hitId, {
                    chatId: from,
                    maxAssignments: hit.HIT.MaxAssignments,
                    question: prompt,
                    isSurvey: true
                });
                reply(`Survey HIT created with ID: ${hitId}. I will post the results when they are ready.`);
            } catch (error) {
                console.error(error);
                reply("Error creating survey HIT. Check the logs for more details.");
            }
        }
    });
}


async function pollHITs(sock) {
    const MESSAGE_LIMIT = 4000; // Character limit for WhatsApp messages

    if (activeHITs.size === 0) {
        return;
    }

    console.log(`Polling ${activeHITs.size} active HITs...`);

    for (const [hitId, hitData] of activeHITs.entries()) {
        try {
            const hit = await getHIT(hitId);
            const now = new Date();
            if (hit.HIT.NumberOfAssignmentsCompleted >= hit.HIT.MaxAssignments || now > new Date(hit.HIT.Expiration)) {
                console.log(`HIT ${hitId} is complete or has expired. Processing results...`);
                await sock.sendMessage(hitData.chatId, { text: `Your results for "*${hitData.question}*" are in! Analyzing the data...` });
                
                const assignments = await getAssignments(hitId);
                let finalMessage = '';

                if (hitData.isSurvey) {
                    const aggregatedAnswers = new Map();
                    let totalAssignmentsCount = 0;

                    assignments.forEach(assignment => {
                        const answerXml = assignment.Answer;
                        const answerBlocks = answerXml.match(/<Answer>([\s\S]*?)<\/Answer>/g);

                        if (answerBlocks && answerBlocks.length > 0) {
                            totalAssignmentsCount++;
                            answerBlocks.forEach(block => {
                                const identifierMatch = block.match(/<QuestionIdentifier>(.*?)<\/QuestionIdentifier>/);
                                const freeTextMatch = block.match(/<FreeText>(.*?)<\/FreeText>/);

                                if (identifierMatch && freeTextMatch) {
                                    const questionIdentifier = identifierMatch[1];
                                    const freeTextAnswer = freeTextMatch[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
                                    
                                    if (!aggregatedAnswers.has(questionIdentifier)) {
                                        aggregatedAnswers.set(questionIdentifier, new Map());
                                    }
                                    const answerCounts = aggregatedAnswers.get(questionIdentifier);
                                    answerCounts.set(freeTextAnswer, (answerCounts.get(freeTextAnswer) || 0) + 1);
                                }
                            });
                        }
                    });

                    if (totalAssignmentsCount > 0) {
                        const allQuestions = Array.from(aggregatedAnswers.keys());
                        let rankedQuestions = allQuestions;

                        try {
                            console.log("Ranking question importance...");
                            rankedQuestions = await rankQuestionImportance(hitData.question, allQuestions);
                        } catch (e) {
                            console.error("Failed to rank questions, using original order.", e);
                        }

                        let rawResultsMessage = `*Full Results for: ${hitData.question}*\n\n`;
                        const includedQuestions = new Set();
                        const leftoverQuestions = new Map();

                        for (const question of rankedQuestions) {
                            if (aggregatedAnswers.has(question)) {
                                const answerCounts = aggregatedAnswers.get(question);
                                
                                // New narrative formatting logic
                                let topAnswer = null;
                                let topCount = -1;
                                const otherAnswers = [];

                                for (const [answer, count] of answerCounts.entries()) {
                                    if (count > topCount) {
                                        if (topAnswer !== null) {
                                            otherAnswers.push({ answer: topAnswer, count: topCount });
                                        }
                                        topAnswer = answer;
                                        topCount = count;
                                    } else {
                                        otherAnswers.push({ answer, count });
                                    }
                                }
                                otherAnswers.sort((a, b) => b.count - a.count);

                                let questionBlock = `*${question}:*\n`;
                                if (topAnswer !== null) {
                                    const topPercentage = ((topCount / totalAssignmentsCount) * 100).toFixed(1);
                                    questionBlock += `The top answer was *"${topAnswer}"* with ${topPercentage}% of responses (${topCount} votes).\n`;

                                    if (otherAnswers.length > 0) {
                                        const otherStrings = otherAnswers.map(item => {
                                            const percentage = ((item.count / totalAssignmentsCount) * 100).toFixed(1);
                                            return `"${item.answer}" (${percentage}%)`;
                                        });
                                        questionBlock += `Other answers included: ${otherStrings.join(', ')}.\n`;
                                    }
                                }
                                questionBlock += '\n';

                                if (rawResultsMessage.length + questionBlock.length <= MESSAGE_LIMIT) {
                                    rawResultsMessage += questionBlock;
                                    includedQuestions.add(question);
                                } else {
                                    leftoverQuestions.set(question, answerCounts);
                                }
                            }
                        }
                        
                        finalMessage = rawResultsMessage;

                        if (leftoverQuestions.size > 0) {
                            console.log("Some results were too long, summarizing leftovers...");
                            const leftoverResultsObj = {};
                            for (const [question, answerCounts] of leftoverQuestions.entries()) {
                                leftoverResultsObj[question] = {};
                                for (const [answer, count] of answerCounts.entries()) {
                                    leftoverResultsObj[question][answer] = count;
                                }
                            }

                            try {
                                const summary = await summarizeResults(hitData.question, leftoverResultsObj);
                                finalMessage += `\n---\n*Summary of Additional Results:*\n${summary}`;
                            } catch (e) {
                                console.error("Error summarizing leftover results:", e);
                                finalMessage += "\n---\n*Could not summarize additional results due to an error.*";
                            }
                        }

                    } else {
                        finalMessage = "No valid survey answers were found.";
                    }

                } else {
                    // Original logic for single-question HITs remains the same
                    let resultsMessage = `*${hitData.question}*\n\n`;
                    const answerCounts = new Map();
                    let totalAssignments = 0;
                    assignments.forEach(assignment => {
                        const answerXml = assignment.Answer;
                        const match = answerXml.match(/<FreeText>(.*?)<\/FreeText>/);
                        const answer = match ? match[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&') : "Could not parse answer.";
                        if (answer !== "Could not parse answer.") {
                            answerCounts.set(answer, (answerCounts.get(answer) || 0) + 1);
                            totalAssignments++;
                        }
                    });
                    if (totalAssignments > 0) {
                        for (const [answer, count] of answerCounts.entries()) {
                            const percentage = ((count / totalAssignments) * 100).toFixed(2);
                            resultsMessage += `"${answer}" - ${count} response(s) (${percentage}%)\n`;
                        }
                    } else {
                        resultsMessage += "No valid answers were found.";
                    }
                    finalMessage = resultsMessage;
                }

                await sock.sendMessage(hitData.chatId, { text: finalMessage });

                for (const assignment of assignments) {
                    if (assignment.AssignmentStatus === "Submitted") {
                        await approveAssignment(assignment.AssignmentId, "Automatically approved by bot.");
                    }
                }

                activeHITs.delete(hitId);
            }
        } catch (error) {
            console.error(`Error polling HIT ${hitId}:`, error);
        }
    }
}

connectToWhatsApp();
