const https = require('https');

async function generateSurvey(prompt) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
        throw new Error('DEEPSEEK_API_KEY not found in .env file');
    }

    const systemPrompt = `
You are an expert in creating surveys for Amazon Mechanical Turk. Your task is to generate the HTML for a survey using the "Crowd HTML Elements" library.
The user will provide a topic, and you must create a survey with appropriate questions and input types to answer the user's topic.
The survey should be concise and contain no more than 3 questions.
Your response must be ONLY the HTML code for the survey, starting with <crowd-form> and ending with </crowd-form>. Do not include any other text or explanation.

Here is an example of a valid survey structure:
<crowd-form answer-format="flatten-objects">
  <crowd-instructions link-text="View instructions" link-type="button">
    <short-summary>
      <p>Please answer the following questions to the best of your ability.</p>
    </short-summary>
  </crowd-instructions>

  <div>
    <p>What is your favorite color for a bird?</p>
    <crowd-input name="favoriteColor" placeholder="example: pink" required></crowd-input>
  </div>

  <div>
    <p>Check this box if you like birds</p>
    <crowd-checkbox name="likeBirds" checked="true" required></crowd-checkbox>
  </div>

  <div>
    <p>On a scale of 1-10, how much do you like birds?</p>
    <crowd-slider name="howMuch" min="1" max="10" step="1" pin="true" required></crowd-slider>
  </div>

  <div>
    <p>Write a short essay describing your favorite bird</p>
    <crowd-text-area name="essay" rows="4" placeholder="Lorem ipsum..." required></crowd-text-area>
  </div>
</crowd-form>
`;

    const postData = JSON.stringify({
        model: 'deepseek-coder',
        messages: [
            {
                role: 'system',
                content: systemPrompt
            },
            {
                role: 'user',
                content: prompt
            }
        ]
    });

    const options = {
        hostname: 'api.deepseek.com',
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'Content-Length': Buffer.byteLength(postData)
        }
    };

    return new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => {
                data += chunk;
            });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try {
                        const response = JSON.parse(data);
                        const surveyHtml = response.choices[0].message.content;
                        resolve(surveyHtml);
                    } catch (error) {
                        reject(new Error('Error parsing DeepSeek API response.'));
                    }
                } else {
                    reject(new Error(`DeepSeek API request failed with status code ${res.statusCode}: ${data}`));
                }
            });
        });

        req.on('error', (e) => {
            reject(new Error(`Problem with request to DeepSeek API: ${e.message}`));
        });

        req.write(postData);
        req.end();
    });
}

async function summarizeResults(originalQuestion, surveyResults) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
        throw new Error('DEEPSEEK_API_KEY not found in .env file');
    }

    const systemPrompt = `
You are a helpful data analyst. You will be given a user's original question and the raw, aggregated results from a survey conducted on Amazon Mechanical Turk to answer it.
Your task is to interpret the data and provide a concise, natural-language summary of the findings that directly answers the user's question.
Format the summary for a WhatsApp message. Use markdown (like *bold* and _italic_) to highlight key findings and make the message visually appealing and easy to digest.
The summary should be easy to read in a WhatsApp message. Start with a direct answer to the question, then briefly explain the key data points from the survey that support your conclusion. Do not just list the statistics again.
`;

    const userPrompt = `Original Question: "${originalQuestion}"\n\nAggregated Survey Results (JSON):\n${JSON.stringify(surveyResults, null, 2)}`;

    const postData = JSON.stringify({
        model: 'deepseek-coder',
        messages: [
            {
                role: 'system',
                content: systemPrompt
            },
            {
                role: 'user',
                content: userPrompt
            }
        ]
    });

    const options = {
        hostname: 'api.deepseek.com',
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'Content-Length': Buffer.byteLength(postData)
        }
    };

    return new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => {
                data += chunk;
            });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try {
                        const response = JSON.parse(data);
                        const summary = response.choices[0].message.content;
                        resolve(summary);
                    } catch (error) {
                        reject(new Error('Error parsing DeepSeek API response for summarization.'));
                    }
                } else {
                    reject(new Error(`DeepSeek API summarization request failed with status code ${res.statusCode}: ${data}`));
                }
            });
        });

        req.on('error', (e) => {
            reject(new Error(`Problem with summarization request to DeepSeek API: ${e.message}`));
        });

        req.write(postData);
        req.end();
    });
}

async function rankQuestionImportance(originalQuestion, surveyQuestions) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
        throw new Error('DEEPSEEK_API_KEY not found in .env file');
    }

    const systemPrompt = `
You are an AI assistant. Given a user's original question and a list of questions from a survey designed to answer it, your task is to rank the survey questions in order of their importance for directly answering the original question.
Your response MUST be ONLY a valid JSON array of strings, where the strings are the questions ranked from most important to least important. Do not include any other text, explanation, or markdown formatting.
`;

    const userPrompt = `Original User Question: "${originalQuestion}"\n\nSurvey Questions to Rank:\n${JSON.stringify(surveyQuestions, null, 2)}`;

    const postData = JSON.stringify({
        model: 'deepseek-coder',
        messages: [
            {
                role: 'system',
                content: systemPrompt
            },
            {
                role: 'user',
                content: userPrompt
            }
        ],
        response_format: { type: "json_object" }
    });

    const options = {
        hostname: 'api.deepseek.com',
        path: '/v1/chat/completions',
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            'Content-Length': Buffer.byteLength(postData)
        }
    };

    return new Promise((resolve, reject) => {
        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => {
                data += chunk;
            });
            res.on('end', () => {
                if (res.statusCode >= 200 && res.statusCode < 300) {
                    try {
                        // The output from the LLM should be a JSON string that is an array of strings.
                        const response = JSON.parse(data);
                        // The actual content we need is likely nested. Let's assume it's in choices[0].message.content
                        // And that content itself is a JSON string that needs to be parsed.
                        const rankedList = JSON.parse(response.choices[0].message.content);
                        if (Array.isArray(rankedList)) {
                           resolve(rankedList);
                        } else {
                           // Sometimes the model wraps the array in an object, e.g. { "ranked_questions": [...] }
                           // Let's try to find an array in the parsed object
                           const foundArray = Object.values(rankedList).find(v => Array.isArray(v));
                           if (foundArray) {
                               resolve(foundArray);
                           } else {
                               reject(new Error('LLM did not return a valid JSON array for ranking.'));
                           }
                        }
                    } catch (error) {
                        console.error("Error parsing ranking response from LLM. Raw response:", data);
                        reject(new Error('Error parsing DeepSeek API response for ranking.'));
                    }
                } else {
                    reject(new Error(`DeepSeek API ranking request failed with status code ${res.statusCode}: ${data}`));
                }
            });
        });

        req.on('error', (e) => {
            reject(new Error(`Problem with ranking request to DeepSeek API: ${e.message}`));
        });

        req.write(postData);
        req.end();
    });
}

module.exports = { generateSurvey, summarizeResults, rankQuestionImportance };
