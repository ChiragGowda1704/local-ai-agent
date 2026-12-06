# Clank — Less typing. More doing.

A fully local AI agent with tool use and document Q&A. It runs on your own machine using
[Ollama](https://ollama.com), so your documents and chats never leave your laptop (live web search is optional and only sends the search query).

![demo](docs/demo.gif)

## Features

- **Agent loop built from scratch**: instructions, tool registry, decision step, execution loop, loop guard and step limit (no agent framework)
- **Tool use**: calculator, clock, file listing, file reading (sandboxed to one folder) and document search
- **Live web search**: current events, scores and prices through Tavily (free tier), with a no-key Wikipedia fallback
- **Repo Agent**: paste a public GitHub URL, ask questions about the code, and get answers with clickable `file:line` citations (semantic search, exact-text grep and file reading tools)
- **RAG over your documents**: drop in `.txt`, `.md` or `.pdf` files. They are chunked, embedded with `nomic-embed-text` and stored in PostgreSQL + pgvector
- **Live streaming**: tokens and tool calls stream to the UI over Server-Sent Events, with a working Stop button that cancels the model request
- **Persistent memory**: conversations are stored in PostgreSQL and fed back to the model as context
- **Modern chat UI**: React + TypeScript, Markdown rendering, animated neural-network background, themes, collapsible sidebar, drag-and-drop uploads

## Architecture

```mermaid
flowchart LR
  UI[React chat UI] -- SSE stream --> API[NestJS API]
  API --> Agent[Agent loop]
  Agent -- chat + tool schemas --> Ollama[(Ollama: qwen2.5)]
  Agent --> Tools[Tool registry]
  Tools --> Calc[calculator / clock / files]
  Tools --> Search[search_documents]
  Search -- embeddings --> Ollama
  Search --> PG[(PostgreSQL + pgvector)]
  API --> PG
```

### How the agent works

1. The user message and recent history are sent to the model together with the list of tools.
2. If the model asks for a tool, the backend runs it and appends the result to the conversation.
3. The loop repeats (max 5 rounds) until the model answers without calling a tool.
4. Every step is streamed to the browser, so you can watch the agent think and act.

### How document search works

1. **Ingest:** file → text (PDFs via `unpdf`) → ~800 character chunks → embeddings → pgvector.
2. **Ask:** question → embedding → nearest chunks by cosine distance → passed to the agent as tool output.
3. Files are hashed, so unchanged documents are never re-embedded.

## Tech stack

| Layer | Technology |
|---|---|
| Model | Ollama (`qwen2.5:7b` for chat, `nomic-embed-text` for embeddings) |
| Backend | NestJS, TypeScript, `pg` |
| Database | PostgreSQL 17 + pgvector |
| Frontend | React, TypeScript, Vite |
| Tests | Vitest |

## Getting started

### Prerequisites

Node.js 22+, [Ollama](https://ollama.com), PostgreSQL 17 with the pgvector extension (or Docker).

### 1. Models

    ollama pull qwen2.5:7b
    ollama pull nomic-embed-text

### 2. Database (either option)

    # Option A: Docker
    docker compose up -d

    # Option B: local PostgreSQL on port 5433 with a database called "agent"
    # and a user "postgres" / password "postgres", then: CREATE EXTENSION vector;

### 3. Backend

    cd backend
    npm install
    npm run start:dev      # http://localhost:3001

### 4. Frontend

    cd frontend
    npm install
    npm run dev            # http://localhost:5173

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3001` | Backend port |
| `DATABASE_URL` | `postgres://postgres:postgres@localhost:5433/agent` | PostgreSQL connection |
| `OLLAMA_URL` | `http://localhost:11434` | Ollama server |
| `OLLAMA_MODEL` | `qwen2.5:7b` | Default chat model (use `qwen2.5:3b` for a faster, lighter one) |
| `OLLAMA_EMBED_MODEL` | `nomic-embed-text` | Embedding model (768 dimensions) |
| `TAVILY_API_KEY` | _(empty)_ | Optional. Enables live web search; without it Clank falls back to Wikipedia |
| `GITHUB_TOKEN` | _(empty)_ | Optional. Lets the Repo Agent index private repositories |
| `VITE_API_URL` | `http://localhost:3001` | Backend URL used by the frontend |

## API

| Method | Route | Description |
|---|---|---|
| POST | `/agent/chat/stream` | Chat with the agent (Server-Sent Events) |
| POST | `/agent/chat` | Same, as a single JSON response |
| GET | `/conversations`, `/conversations/:id` | List and load chats |
| DELETE | `/conversations/:id` | Delete a chat |
| GET | `/documents` | List indexed documents |
| POST | `/documents/upload` | Upload and index a file (multipart, field `file`) |
| POST | `/documents/search` | Debug: semantic search over chunks |
| DELETE | `/documents/:source` | Remove a document |
| GET, POST | `/repos` | List repos / add or re-index a GitHub repo |
| DELETE | `/repos/:id` | Remove an indexed repo |

## Tests

    cd backend
    npx vitest run

## Ideas for next steps

- Hybrid search (keyword + vector) and re-ranking
- Source citations with page numbers for PDFs
- More tools (web search, calendar, code execution in a sandbox)
- Authentication and per-user knowledge bases
