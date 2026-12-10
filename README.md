# Gita Wisdom

A small React + Express chatbot grounded in the supplied edition of *The Bhagavad Gita*. The server extracts PDF text once, caches page-aware chunks locally, and uses a cached embedding index for semantic retrieval when an OpenAI key is configured. Without a key, local text search and source passages still work; generated answers are clearly marked as needing API setup.

## Run it

Requirements: Node.js 20 or newer.

```sh
npm install
cp .env.example .env
# Add your OPENAI_API_KEY to .env for generated answers.
npm run dev
```

Open <http://localhost:3000>. Keep `.env` private; the browser never receives the API key.

`npm run build` creates the production frontend. Run it with `npm start` (and the same `.env`).

## PDF source and index

The source PDF is kept local and is not included in the public repository. Place your edition at `data/The Bhagavad Gita.pdf`, or set `GITA_PDF_PATH` to a local PDF path in `.env`. On startup, the server fingerprints the PDF. It extracts text and creates page-specific chunks only when the file changes, then stores them and any embeddings in `data/cache/gita-index.json`. That cache is local and ignored by Git. The first semantic index needs `OPENAI_API_KEY`; later starts reuse its saved vectors. If no key is present, the app uses local BM25 text search. If the PDF is scanned and has no selectable text, OCR it before using it.

## Models and cost

Defaults are `text-embedding-3-small` for embeddings and `gpt-4o-mini` for answers. Change `OPENAI_EMBEDDING_MODEL`, `OPENAI_CHAT_MODEL`, and optionally `OPENAI_BASE_URL` in `.env`. Embeddings for the document are created in batches once per PDF/model and cached; each question uses one query embedding and one answer request. The server limits retrieved context and conversation history.

The app shows exact retrieved PDF excerpts with PDF page numbers. Chapter/verse labels are shown only when a label can be read in the retrieved text. It does not promise a verse quotation if the edition does not provide one in the retrieved passages.

## Included behavior

- English and Hindi question handling, with short conversation context for follow-ups.
- Local chat history, new conversations, copy answer, source passage cards, and responsive layout.
- Honest “not enough support in this edition” responses when retrieval returns no passages.
- API health status at `/api/health`.
