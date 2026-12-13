# Aadhya AI — Multilingual Personal AI Assistant

Aadhya AI is a full-stack, multilingual personal AI assistant supporting **Gujarati** (native script & Roman Gujarati), **Hindi** (Devanagari & Hinglish), and **English**. Built with Node.js, Express, SQLite (`sql.js`), and the official Google Gemini `@google/genai` SDK.

## Features

- **Multilingual Intelligence**: Automatically detects the user's language (Gujarati, Roman Gujarati, Hindi, Hinglish, English, or mixed) and replies in the matching language and style.
- **Advanced Coding Assistant**: Generates complete working code with syntax highlighting, copy-code buttons, project structure guidance, run instructions, and debugging help.
- **Persistent Conversation Memory**: Stores isolated conversations and messages in SQLite (`data/aadhya.sqlite`), supports creating/renaming/deleting/clearing chats, and summarizes older messages automatically when conversations grow long.
- **Real File Analysis**: Analyzes PDFs, images (JPG, PNG, WEBP), and plain-text/code files (TXT, MD, CSV, JSON, JS, PY, HTML, CSS, Java, C/C++). Uses `inlineData` for smaller files and the official Gemini Files API for larger files (> 4 MB), deleting temporary files immediately after processing.
- **Modern Responsive UI**: Professional light theme by default with a persistent Light/Dark toggle, clean sidebar navigation, English-only interface labels, Coding Help and Study Help starter cards, Markdown rendering, copy response, regenerate response, and error recovery.
- **Voice Input**: Browser speech recognition can dictate into the message box in English, Hindi, or Gujarati where supported. The user reviews and sends the transcript.
- **Separate Voice Chat**: Turn-by-turn voice conversation launched from the sidebar, using browser speech recognition and speech synthesis. Aadhya prefers a feminine-sounding installed voice when the browser exposes a suitable voice. This is not always-on or real-time streaming; device and browser support varies.
- **AI Disclaimer**: Displays “AI can make mistakes. Check important info.”
- **API Security**: `GEMINI_API_KEY` stays strictly on the backend, `.env` is excluded in `.gitignore`, and static serving is restricted to `frontend/`.

## Project Structure

```text
Aadhya-AI/
├── backend/
│   ├── config/env.js            # Environment config & validation
│   ├── db/database.js           # SQLite persistence layer (sql.js)
│   ├── middleware/upload.js     # Multer file type & size validation
│   ├── routes/
│   │   ├── chatRoutes.js        # Conversations CRUD, chat, regenerate
│   │   └── healthRoutes.js      # Health & capability status
│   ├── services/
│   │   ├── aiService.js         # @google/genai client, prompt, memory, retries
│   │   └── fileService.js       # inlineData, Gemini Files API & temp cleanup
│   └── server.js                # Express app & graceful shutdown
├── frontend/
│   ├── css/styles.css           # Light/dark responsive theme styling
│   ├── js/
│   │   ├── api.js               # Backend HTTP client
│   │   ├── app.js               # UI state & event controller
│   │   ├── markdown.js          # Safe Markdown & syntax highlighting
│   │   └── voice.js             # Planned voice compatibility detection
│   └── index.html               # Main application HTML
├── tests/                       # Verification scripts
├── .env.example                 # Environment template
├── .gitignore
├── package.json
└── server.js                    # Root entry wrapper
```

## Setup Instructions

1. **Install dependencies**:
   ```bash
   npm install
   ```

2. **Configure environment variables**:
   Copy `.env.example` to `.env`:
   ```bash
   cp .env.example .env
   ```
   Open `.env` and set your Google Gemini API key (get one from Google AI Studio):
   ```env
   GEMINI_API_KEY=your_actual_api_key_here
   ```
   *(Optional)* Adjust `PORT`, `GEMINI_MODEL` (default `gemini-3.5-flash-lite`), or `MAX_FILE_SIZE_MB` (default `20`).

3. **Start the application**:
   ```bash
   npm start
   ```
   Or for development auto-reload:
   ```bash
   npm run dev
   ```
   Open **http://localhost:3000** in your browser.

4. **Stop the application**:
   Press `Ctrl + C` in the terminal where the server is running.

## Voice & Browser Limitations

- Voice input and Voice Chat use browser-provided speech recognition and speech synthesis. Google Chrome generally has the broadest Web Speech API support, but availability varies by browser, operating system, installed voices, network, and language.
- Gujarati speech recognition or speech output may not be available on every device. The UI reports capability limitations rather than pretending the feature works.
- Voice Chat is turn-by-turn: tap to speak, wait for Aadhya's reply, then tap again. It is not a continuous real-time audio stream.
- Audio and video file uploads are not enabled in this release.
- Gemini API usage remains subject to the model provider's current quotas and rate limits.


## Deploying to Vercel (serverless preview)

This repository includes `api/index.js` and `vercel.json` for a Vercel deployment. Import the GitHub repository into Vercel and add this environment variable in **Project Settings → Environment Variables**:

- `GEMINI_API_KEY` — your Google AI Studio API key (keep it private; never commit it to GitHub).

You can optionally set `GEMINI_MODEL` and `GEMINI_FALLBACK_MODEL`. Redeploy after changing environment variables.

### Important limitations of this Vercel setup

- SQLite is placed under `/tmp` on Vercel. Vercel function storage is temporary and may be reset; separate serverless instances do not share the same SQLite file. Conversation history is therefore **not guaranteed to persist or stay consistent** on Vercel. Add a hosted database later for reliable persistent chat history.
- File uploads are limited to 4 MB on Vercel to stay below the serverless request-body limit. Local development retains the configured limit (20 MB by default).
- Voice input/output uses browser features and depends on the visitor's browser and installed voices.
- This deployment adapter is intended to make the app run as a Vercel serverless app; test chat, history, and uploads on the deployed URL before sharing it publicly.

### Deploy steps

1. Push this project to a **private GitHub repository** (recommended while developing).
2. In Vercel, choose **Add New → Project** and import that repository.
3. Keep the project root as the repository root. Vercel should detect the included `vercel.json`.
4. Add `GEMINI_API_KEY` under **Settings → Environment Variables**. Do not put the real key in GitHub or frontend files.
5. Deploy, then open the deployment URL and test `/api/health` and a chat message.

If a real Gemini key was ever committed to a public repository, revoke it and create a replacement before deploying.


## Daily token guard

- Default budget: **20,000 estimated tokens per IP per rolling 24-hour window**.
- Default maximum AI response size: **2,048 output tokens per reply**.
- Configure with `DAILY_TOKEN_LIMIT` and `MAX_OUTPUT_TOKENS` in local `.env` or Vercel Environment Variables.
- Token counts in this starter guard are estimates based on text length (about 4 characters per token), not exact Gemini billing token counts.
- The daily counter is in server memory and is best-effort only. On Vercel, separate serverless instances/restarts do not share memory, and people sharing one public IP may share a counter. It is **not a strict per-person security or cost limit**. For strict enforcement, add login and a persistent shared database/Redis counter and record Gemini `usageMetadata`.
