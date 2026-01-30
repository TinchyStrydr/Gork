# Developer Guide: WhatsApp MTurk Bot

## Overview

This document explains the more complex, AI-driven parts of this WhatsApp bot. The bot's primary function is to take a user's question via the `!ask` command, intelligently design a survey to answer it using a Large Language Model (LLM), post the survey to Amazon Mechanical Turk, and then process and summarize the results for the user.

---

## 1. Core AI Workflow (`!ask` command)

The `!ask` command triggers a sophisticated, multi-step, asynchronous workflow that spans several modules.

**Step-by-Step Flow:**

1.  **User Input (`index.js`):** A user sends a message like `!ask do people prefer cats or dogs?`. The `messages.upsert` event handler in `index.js` captures this.

2.  **Survey Generation (`deepseek.js`):** The bot calls the `generateSurvey()` function in `deepseek.js`. This function sends the user's question to the DeepSeek LLM, instructing it to create a concise, multi-question survey (max 3 questions) in the HTML format required by MTurk's "Crowd HTML Elements".

3.  **HIT Creation (`mturk.js`):** The generated survey HTML is passed to the `createSurveyHit()` function in `mturk.js`. This function wraps the HTML in the necessary XML structure and posts the survey (as a "HIT") to the MTurk platform. The HIT ID is returned.

4.  **Polling (`index.js`):** The `pollHITs()` function in `index.js` runs on a regular interval. It checks the status of all active HITs.

5.  **Result Processing (`index.js` & `deepseek.js`):** Once a HIT is complete, `pollHITs()` fetches the results and triggers the "Smart Hybrid" processing logic (see Section 3 below) to generate the final message for the user. This involves another two calls to the LLM to rank and summarize results.

---

## 2. Automated Session Recovery

The bot uses the `@whiskeysockets/baileys` library, which can sometimes encounter unrecoverable session errors (e.g., "Bad MAC", "No session record"). These errors leave the bot connected but unable to process messages.

To handle this, a non-obvious recovery mechanism is built into `index.js`.

**How it Works:**

1.  **Log Interception:** A custom logger (`logInspectorStream`) is passed to the WhatsApp client. This stream inspects every internal log message from the client library in real-time.
2.  **Error Detection:** It specifically scans for fatal error strings like "Bad MAC" or "No session record".
3.  **Cleanup & Exit:** If a fatal error is detected, the bot:
    a. Prints a `[FATAL SESSION ERROR]` message to the console.
    b. Deletes the `./auth_info_baileys/` directory to clear the corrupted session state.
    c. Exits the process with `process.exit(1)`.

**Requirement:** For this to work, the bot **must** be run with a process manager (like `pm2` or `nodemon`) or a simple shell loop (e.g., `while true; do node index.js; done`). This ensures that after the bot exits, it will automatically restart in a clean state, ready for a new QR code scan.

---

## 3. "Smart Hybrid" Result Processing

To provide the user with the most useful data in a concise format, the final result processing is highly nuanced. This logic is located in the `pollHITs()` function inside the `if (hitData.isSurvey)` block.

**Step-by-Step Flow:**

1.  **Data Aggregation:** First, the raw XML answers from all MTurk assignments are parsed and aggregated.

2.  **Importance Ranking (`deepseek.js`):** The bot calls `rankQuestionImportance()` to send the original user query and the list of survey questions to the LLM. The LLM returns a ranked list of the questions from most to least important.

3.  **Iterative Message Building:** The bot iterates through the *ranked* questions. It formats the raw results for each question into a readable, narrative block (e.g., "The top answer was 'X' with 50% of the vote..."). It adds these blocks to the final message one by one, but only if they fit within a character limit (`MESSAGE_LIMIT`).

4.  **Partial Summarization:** If the raw results for all questions don't fit, the bot takes the "leftover" (less important) questions. It sends the data for *only these leftover questions* to the `summarizeResults()` function in `deepseek.js`.

5.  **Final Output:** The user receives a hybrid message containing the full raw data for the most important questions, followed by a clearly labeled summary of the less critical, leftover results.

---

## 4. Key Configuration

-   **API Keys:** All necessary API keys (`AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `DEEPSEEK_API_KEY`) must be stored in the `.env` file at the project root.
-   **MTurk HIT Parameters:** Default parameters for surveys (Reward, HIT lifetime, etc.) are hardcoded in the `hitParams` objects inside the `createHit()` and `createSurveyHit()` functions in `mturk.js`.
-   **Command Prefix:** The prefix for commands (e.g., `!`) is set in `config.json`.
