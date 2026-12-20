# Cindrix

**A voice assistant that answers from real sources, in English and Hindi.**
Talk or type. Cindrix checks live weather, prices and the web when a question needs it, answers from its own knowledge base and your documents, and speaks back with a natural voice.

**Live demo:** https://cindrix-ai.onrender.com/ · **Repo:** https://github.com/Jiten28/Cindrix

![Cindrix home screen](docs/screenshots/landing-dark.png)

---

## Highlights

- **Voice mode** — a full-screen conversation with a particle orb that listens, thinks and pulses with the voice as it speaks. Captions underneath, hands-free mode, tap the orb to interrupt.
- **Dictation** — the mic button in the message box turns speech into text, ready to edit before sending.
- **Smart tools** — a small planner model decides when a message needs live weather, crypto prices or a web search. No fixed keywords: it understands English, Hindi and Hinglish, and follow-ups like "and tomorrow?".
- **Grounded answers** — retrieval over an indexed knowledge base (FAISS), uploaded PDFs, Word files and images, with guardrails that decline instead of guessing.
- **Natural voices for free** — the device's own voice or Piper (English and Hindi) on the server. Users can add their own Sarvam API key for Sarvam voices and speech recognition.
- **Works everywhere** — desktop, Mac, Windows, iPhone and Android, in light and dark themes, in English, Hindi, Spanish and French.
- **Resilient** — three AI providers (Groq → Mistral → Gemini) with retries, and every voice falls back to the device voice so replies are never silent.

## Screenshots

| Chat with live data | Voice mode |
|---|---|
| ![Weather answer in the chat](docs/screenshots/chat-light.png) | ![Voice mode with captions](docs/screenshots/voice-mode.png) |

| Light theme | Settings |
|---|---|
| ![Home screen in light theme](docs/screenshots/landing-light.png) | ![Voice, location and account settings](docs/screenshots/settings.png) |

| + menu | Model picker |
|---|---|
| ![Attach, voice and quick-ask menu](docs/screenshots/plus-menu.png) | ![Model picker](docs/screenshots/model-picker.png) |

**On a phone**

![Home, voice mode and chat on a phone](docs/screenshots/mobile.png)

## How it works

```
You (voice or text)
   │
   ├─ speech to text ──── browser recognition, or Sarvam with the user's own key
   │
   ├─ planner model ───── needs live data?  weather · crypto · web search
   │
   ├─ knowledge ───────── uploaded document · indexed knowledge base (FAISS)
   │
   ├─ answer ──────────── Groq → Mistral → Gemini, with guardrails
   │
   └─ voice ───────────── device voice · Piper · Sarvam, with captions
```

### Tools

| Tool | Source | Notes |
|---|---|---|
| Weather | Open-Meteo, with wttr.in as backup | Current conditions plus today, tomorrow or the week. Uses the home city or device location from Settings for "weather here". Never guessed by a model. |
| Crypto prices | CoinGecko | USD, INR, EUR, GBP |
| Web search | Tavily | Answers end with source links |
| Image search | Tavily | "image of …" |

The planner (`app/agents/planner.py`) runs on a small, fast model (`openai/gpt-oss-20b` on Groq, or Mistral if Groq is down). If neither is reachable, simple keyword rules take over.

### Knowledge base (RAG)

- **Chunking:** four strategies — fixed-size with overlap, semantic sentence-packing, metadata-aware passage units, and a hybrid that indexes short passages whole and splits only long ones (`app/rag/chunking.py`).
- **Retrieval:** FAISS `IndexFlatIP` over L2-normalised vectors (cosine similarity), with an exact numpy fallback. Embeddings: Gemini `gemini-embedding-001`.
- **Dataset:** a bounded slice of `ai4bharat/MSMARCO-XI` (Hindi), about 868 chunks, shipped in `rag_index/`.
- **Guardrails:** unsafe-input blocking and a three-band grounding decision — answer strictly from the excerpts, decline when the match is weak, or answer conversationally when the corpus isn't about the question.
- **Latency:** vector search takes about 1 ms (P70 ~1.1 ms). End-to-end time is dominated by the embedding call (~0.47 s P70) and generation (~1.5 s P70). Full table in [`docs/Testing.md`](docs/Testing.md).

### Voice

| | Default | Options |
|---|---|---|
| Speech to text | Browser speech recognition (Chrome, Edge, Safari) | Sarvam `saaras:v3` with the user's own key — works in every browser |
| Text to speech | **Automatic:** the device voice when it sounds natural, otherwise Piper | Device voice, Piper (Alan, Ryan, Cori, Lessac, Rohan, Pratham, Priyamvada), Sarvam `bulbul:v3` |

Sarvam keys are stored only in the user's browser and sent only with their own voice requests. Piper voices download on first use; the two defaults are built into the Docker image.

### The orb

A 220-point Fibonacci-lattice particle sphere whose motion shows what Cindrix is doing:

| State | Motion |
|---|---|
| Idle | Slow breathing pulse; gathers from scattered particles on page load |
| Listening | Particles wander outward and back |
| Thinking | Faster rotation |
| Speaking | A ripple travels around the sphere, following the loudness of the voice |

Full spec in [`docs/Design.md`](docs/Design.md).

## Tech stack

- **Backend:** Python, Flask, gunicorn
- **AI:** Groq (`gpt-oss-120b`, `gpt-oss-20b`), Mistral (`mistral-small-latest`), Gemini (fallback, embeddings, image questions)
- **Voice:** Piper TTS, Web Speech API, Sarvam (optional)
- **Retrieval:** FAISS, numpy
- **Frontend:** HTML, CSS and vanilla JavaScript — canvas particle sphere, no framework
- **Storage:** JSON files (users, conversations, analytics)
- **Deploy:** Docker on Render

## Run it locally

```bash
git clone https://github.com/Jiten28/Cindrix.git
cd Cindrix
pip install -r requirements.txt
cp .env.example .env      # add your keys (see below)
python run.py             # http://127.0.0.1:5000
```

The knowledge-base index is already in `rag_index/`. To rebuild it: `python -m app.rag.ingest` (Gemini's free embedding quota allows the default 75-row ingest in one run).

Run the tests:

```bash
pytest tests/
```

## Environment variables

All the services below have free plans.

| Key | Required | What it's for |
|---|---|---|
| `GROQ_API_KEY` | Yes | Main AI model and the tool planner — [console.groq.com](https://console.groq.com) |
| `GOOGLE_API_KEY` | Yes | Embeddings for the knowledge base, image questions, last-resort fallback — [aistudio.google.com](https://aistudio.google.com) |
| `FLASK_SECRET_KEY` | Yes (in production) | Signs login sessions. Any long random string. |
| `MISTRAL_API_KEY` | Recommended | Free fallback when Groq hits its daily limit — [console.mistral.ai](https://console.mistral.ai), "Experiment" plan, no card |
| `TAVILY_API_KEY` | Recommended | Web and image search — [tavily.com](https://tavily.com) |
| `ADMIN_EMAILS` | Optional | Comma-separated emails that get the admin panel |
| `SARVAM_API_KEY` | Optional | Only with `SARVAM_USE_SERVER_KEY=true`, to share one Sarvam key with all users. Otherwise users add their own in Settings. |
| `GROQ_MODEL`, `MISTRAL_MODEL`, `PLANNER_MODEL` | Optional | Override the default models |
| `RAG_*` | Optional | Knowledge-base settings; the defaults match the shipped index |

## Deploy on Render

1. Create a **Web Service** from this repo; Render detects the `Dockerfile`.
2. Add the environment variables above.
3. Deploy. The build checks that FAISS imports, the index loads and the default Piper voices download.

**Free plan notes**

- The service sleeps after 15 minutes without traffic and takes about a minute to wake up. A free uptime monitor that pings the site every 10 minutes keeps it awake.
- Files written at runtime (accounts, chat history, uploads) are lost when the service restarts or redeploys. For permanent accounts, move storage to a hosted database or use a paid instance with a disk.
- The free CPU is slow for Piper, so "Automatic" voice prefers the device voice.

## Project structure

```
app/
  agents/      router.py (request flow), planner.py (tool choice)
  ai/          groq, mistral, gemini clients · retry.py (fallback chain) · tts.py · stt.py
  api/         chat, voice, upload, auth and admin routes
  rag/         chunking, ingest, vector store, guardrails, benchmark
  tools/       weather, crypto, search, documents
  memory/      conversations and attachments
frontend/      index.html · css/style.css · js/app.js · particle-sphere.js · i18n/
rag_index/     prebuilt FAISS index
docs/          PRD, architecture, design, testing, screenshots
tests/         pytest suite
```

## Project docs

- [`docs/PRD.md`](docs/PRD.md) — product goals and scope
- [`docs/Architecture.md`](docs/Architecture.md) — data flow and RAG pipeline design
- [`docs/Design.md`](docs/Design.md) — visual identity, colours, animation spec
- [`docs/Testing.md`](docs/Testing.md) — test coverage and measured latency
- [`docs/Rules.md`](docs/Rules.md) — coding conventions
- [`docs/Phases.md`](docs/Phases.md) — delivery history
- [`docs/Memory.md`](docs/Memory.md) — technical decisions
