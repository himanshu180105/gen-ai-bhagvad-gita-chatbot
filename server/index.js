import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { PDFParse } from 'pdf-parse';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourcePath = path.resolve(root, process.env.GITA_PDF_PATH || './data/The Bhagavad Gita.pdf');
const cacheDir = path.join(root, 'data', 'cache');
const cachePath = path.join(cacheDir, 'gita-index.json');
const embeddingModel = process.env.OPENAI_EMBEDDING_MODEL || 'text-embedding-3-small';
const chatModel = process.env.OPENAI_CHAT_MODEL || 'gpt-4o-mini';
const apiBase = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const indexSchemaVersion = 2;
let indexPromise;
let indexState = { status: 'starting', pages: 0, chunks: 0, message: '' };

const stopWords = new Set('a an and are as at be by can do for from how i in is it me my of on or should the to what when why with you your क्या कैसे को है हैं का की के और में पर से मैं यह वह आप करो करें बताओ'.split(' '));
const relatedTerms = {
  karma: ['action', 'work', 'deed', 'duty', 'कर्म', 'कर्मयोग'],
  action: ['karma', 'work', 'duty', 'कर्म', 'कर्मयोग'],
  duty: ['karma', 'action', 'dharma', 'कर्म', 'धर्म'],
  mind: ['thought', 'control', 'practice', 'मन', 'चित्त'],
  control: ['mind', 'practice', 'discipline', 'मन', 'संयम'],
  anger: ['wrath', 'desire', 'क्रोध'],
  failure: ['success', 'result', 'equanimity', 'फल', 'सफलता'],
  fear: ['fearless', 'courage', 'भय', 'शोक'],
  purpose: ['duty', 'dharma', 'soul', 'journey', 'धर्म', 'जीवन'],
  life: ['purpose', 'duty', 'journey', 'जीवन'],
  कर्म: ['karma', 'action', 'work', 'कर्मयोग'],
  कर्मयोग: ['karma', 'action', 'work', 'duty'],
  धर्म: ['dharma', 'duty', 'righteousness', 'कर्म'],
  भय: ['fear', 'fearlessness', 'courage'],
  असफलता: ['failure', 'success', 'result'],
  सफलता: ['success', 'failure', 'result'],
  उद्देश्य: ['purpose', 'life', 'duty', 'dharma'],
  नियंत्रित: ['control', 'mind', 'discipline'],
  जीवन: ['धर्म', 'कर्म', 'purpose', 'life'],
  क्रोध: ['anger', 'mind', 'desire'],
  मन: ['mind', 'control', 'practice'],
};

function tokenize(text) {
  return (text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) || [])
    .map((term) => ({ fearlessness: 'fear', fearless: 'fear', fearful: 'fear', fears: 'fear', angry: 'anger', wrath: 'anger', minds: 'mind', actions: 'action', results: 'result', deeds: 'deed' }[term] || term))
    .filter((term) => term.length > 1 && !stopWords.has(term));
}

function expandQuery(question) {
  const direct = tokenize(question);
  const actionTerms = new Set(['control', 'overcome', 'handle', 'manage', 'focus', 'deal']);
  const terms = new Map();
  for (const term of direct) terms.set(term, Math.max(terms.get(term) || 0, actionTerms.has(term) ? 1 : 3.5));
  for (const term of direct) for (const related of relatedTerms[term] || []) {
    const normalized = tokenize(related)[0];
    if (normalized && !terms.has(normalized)) terms.set(normalized, 0.35);
  }
  return [...terms.entries()].map(([term, weight]) => ({ term, weight, direct: weight > 1 }));
}

function cleanPageText(text) {
  return text.replace(/\u0000/g, '').replace(/[\t\f]+/g, ' ').split('\n').filter((line) => {
    const artifacts = (line.match(/[{}$@~^`Ÿ§<>]/g) || []).length;
    const letters = (line.match(/[\p{L}\p{N}]/gu) || []).length;
    return artifacts < 3 || artifacts / Math.max(letters, 1) < 0.12;
  }).join('\n').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

function splitPage(page, maxChars = 1100, overlap = 140) {
  const text = cleanPageText(page.text);
  if (!text) return [];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const boundary = text.lastIndexOf('\n', end);
      if (boundary > start + maxChars * 0.58) end = boundary;
      else {
        const sentence = text.lastIndexOf('. ', end);
        if (sentence > start + maxChars * 0.58) end = sentence + 1;
      }
    }
    const content = text.slice(start, end).trim();
    if (content) chunks.push({ page: page.page, text: content });
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

async function parsePdf(pdfBuffer) {
  const parser = new PDFParse({ data: new Uint8Array(pdfBuffer) });
  try {
    const result = await parser.getText();
    if (result.pages?.length) {
      return result.pages.map((page, i) => ({ page: page.num || i + 1, text: page.text || '' }));
    }
    return (result.text || '').split('\f').map((text, i) => ({ page: i + 1, text }));
  } finally {
    await parser.destroy();
  }
}

async function requestEmbeddings(texts) {
  const response = await fetch(`${apiBase}/embeddings`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: embeddingModel, input: texts }),
  });
  if (!response.ok) throw new Error(`Embedding request failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  const data = await response.json();
  return data.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
}

async function writeCache(index) {
  await fs.mkdir(cacheDir, { recursive: true });
  const tempPath = `${cachePath}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(index));
  await fs.rename(tempPath, cachePath);
}

async function ensureEmbeddings(index) {
  if (!process.env.OPENAI_API_KEY) return index;
  if (index.embeddingModel === embeddingModel && index.vectors?.length === index.chunks.length) return index;
  if (index.embeddingModel !== embeddingModel) {
    index.embeddingModel = embeddingModel;
    index.vectors = [];
  }
  index.vectors ||= [];
  try {
    for (let offset = index.vectors.length; offset < index.chunks.length; offset += 64) {
      const batch = index.chunks.slice(offset, offset + 64).map((chunk) => chunk.text);
      index.vectors.push(...await requestEmbeddings(batch));
      await writeCache(index);
      indexState = { ...indexState, status: 'indexing', message: `Preparing search · ${index.vectors.length} of ${index.chunks.length}` };
    }
  } catch (error) {
    indexState = { ...indexState, status: 'ready', message: 'Using local text search; embeddings can be prepared after API setup.' };
    console.error(error.message);
  }
  return index;
}

async function buildIndex() {
  indexState = { status: 'loading', pages: 0, chunks: 0, message: 'Reading the Gita PDF' };
  let pdfBuffer;
  try {
    pdfBuffer = await fs.readFile(sourcePath);
  } catch {
    indexState = { status: 'unavailable', pages: 0, chunks: 0, message: `PDF not found at ${sourcePath}` };
    return null;
  }
  const fingerprint = crypto.createHash('sha256').update(pdfBuffer).digest('hex');
  let index;
  try {
    const cached = JSON.parse(await fs.readFile(cachePath, 'utf8'));
    if (cached.fingerprint === fingerprint && Array.isArray(cached.chunks)) {
      index = cached;
      if (index.schemaVersion !== indexSchemaVersion) {
        index.chunks = index.chunks.map((chunk) => ({ ...chunk, text: cleanPageText(chunk.text) })).filter((chunk) => chunk.text);
        if (index.vectors?.length) index.vectors = [];
        index.schemaVersion = indexSchemaVersion;
        await writeCache(index);
      }
    }
  } catch { /* A missing or stale cache is rebuilt from the source PDF. */ }
  if (!index) {
    indexState = { status: 'loading', pages: 0, chunks: 0, message: 'Extracting PDF text for the first time' };
    const pages = await parsePdf(pdfBuffer);
    const chunks = pages.flatMap(splitPage);
    if (!chunks.length) throw new Error('No selectable text was found in the PDF. Use a text-based PDF or OCR it first.');
    index = { fingerprint, schemaVersion: indexSchemaVersion, pages: pages.length, chunks, vectors: [], embeddingModel };
    await writeCache(index);
  }
  indexState = { status: 'ready', pages: index.pages, chunks: index.chunks.length, message: '' };
  index = await ensureEmbeddings(index);
  indexState = { status: 'ready', pages: index.pages, chunks: index.chunks.length, message: index.vectors?.length === index.chunks.length ? 'PDF indexed with semantic search' : 'PDF indexed with local text search' };
  return index;
}

function getIndex() {
  if (!indexPromise) indexPromise = buildIndex().catch((error) => {
    indexState = { status: 'error', pages: 0, chunks: 0, message: error.message };
    console.error('Gita index error:', error);
    throw error;
  });
  return indexPromise;
}

function cosineSimilarity(a, b) {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / (Math.sqrt(normA * normB) || 1);
}

function lexicalSearch(question, chunks, limit) {
  const queryTerms = expandQuery(question);
  const topics = new Set(tokenize(question));
  const total = chunks.length;
  const docFreq = new Map();
  const tokenized = chunks.map((chunk) => {
    const terms = tokenize(chunk.text);
    for (const term of new Set(terms)) docFreq.set(term, (docFreq.get(term) || 0) + 1);
    return terms;
  });
  const avgLength = tokenized.reduce((sum, terms) => sum + terms.length, 0) / (total || 1);
  return chunks.map((chunk, i) => {
    const terms = tokenized[i];
    const counts = new Map();
    for (const term of terms) counts.set(term, (counts.get(term) || 0) + 1);
    let score = 0;
    let directMatches = 0;
    for (const { term, weight, direct } of queryTerms) {
      const frequency = counts.get(term) || 0;
      if (!frequency) continue;
      if (direct) directMatches++;
      const idf = Math.log(1 + (total - (docFreq.get(term) || 0) + 0.5) / ((docFreq.get(term) || 0) + 0.5));
      score += weight * idf * (frequency * 2.2) / (frequency + 1.2 * (0.25 + 0.75 * terms.length / (avgLength || 1)));
    }
    if (directMatches > 1) score *= 1 + Math.min(0.6, (directMatches - 1) * 0.12);
    const lowerText = chunk.text.toLocaleLowerCase();
    if (topics.has('fear') && /\bfearlessness\b|\bfearless\b/i.test(lowerText)) score *= 1.8;
    if (topics.has('anger') && /\banger occurs\b|\bdevoid of anger\b/i.test(lowerText)) score *= 1.5;
    if (topics.has('failure') && /\bsuccess or failure\b|\bunmoved by success or failure\b/i.test(lowerText)) score *= 2;
    if (topics.has('karma') && /\bkarma yoga\b|\bkarma yogis\b/i.test(lowerText)) score *= 1.6;
    if (topics.has('purpose') && /\bjourney of life\b|\bpurpose of life\b|\bmeaning of life\b/i.test(lowerText)) score *= 1.5;
    return { ...chunk, score };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
}

async function retrieve(question, index, limit = 5) {
  if (process.env.OPENAI_API_KEY && index.vectors?.length === index.chunks.length) {
    try {
      const [queryVector] = await requestEmbeddings([question]);
      return index.chunks.map((chunk, i) => ({ ...chunk, score: cosineSimilarity(queryVector, index.vectors[i]) }))
        .sort((a, b) => b.score - a.score).slice(0, limit).filter((item) => item.score >= 0.2);
    } catch (error) {
      console.error('Query embedding failed; using local text search:', error.message);
    }
  }
  return lexicalSearch(question, index.chunks, limit).slice(0, limit);
}

async function generateAnswer(question, history, sources) {
  const context = sources.map((source, i) => `[Source ${i + 1} | PDF page ${source.page}]\n${source.text}`).join('\n\n');
  const response = await fetch(`${apiBase}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: chatModel,
      temperature: 0.3,
      max_tokens: 650,
      messages: [
        { role: 'system', content: `You are a thoughtful guide to the Bhagavad Gita. Answer in the language the seeker used (English or Hindi), with warmth and clarity. Use only the supplied PDF passages for claims about scripture. If they do not support an answer, say the edition does not give enough information. Never invent Sanskrit, a chapter/verse number, a translation, or a quotation. Quote Sanskrit only when those exact words appear in the supplied passages. Clearly distinguish scripture from your explanation. Refer to sources only by their provided PDF page numbers. Offer a practical reflection when useful. Keep the answer concise.\n\nPDF PASSAGES:\n${context}` },
        ...history,
        { role: 'user', content: question },
      ],
    }),
  });
  if (!response.ok) throw new Error(`Answer request failed (${response.status}): ${(await response.text()).slice(0, 300)}`);
  const data = await response.json();
  return data.choices?.[0]?.message?.content?.trim() || 'I could not form a grounded answer from the retrieved passages.';
}

function getVerseLabel(text) {
  const explicit = text.match(/(?:chapter|ch\.?|अध्याय)\s*(\d{1,2})\s*[,.:\-–]?\s*(?:verse|shloka|श्लोक)\s*(\d{1,3})/i);
  if (explicit) return `${explicit[1]}.${explicit[2]}`;
  const match = text.match(/\((\d{1,2})\.(\d{1,3})\)(?!\.\d)/);
  if (match) {
    const precedingText = text.slice(Math.max(0, match.index - 14), match.index);
    if (!/\bverse\s*$/i.test(precedingText)) return `${match[1]}.${match[2]}`;
  }
  return null;
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '24kb' }));

  app.get('/api/health', async (_req, res) => {
    res.json({ ...indexState, pdfAvailable: indexState.status !== 'unavailable', aiConfigured: Boolean(process.env.OPENAI_API_KEY), chatModel, embeddingModel });
  });

  app.post('/api/chat', async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim().slice(0, 1200) : '';
    if (!question) return res.status(400).json({ error: 'Write a question to begin.' });
    try {
      const index = await getIndex();
      if (!index) return res.status(503).json({ error: 'The Gita PDF is not available. Check GITA_PDF_PATH.' });
      const hits = await retrieve(question, index);
      const sources = hits.map((hit) => ({ page: hit.page, verse: getVerseLabel(hit.text), text: hit.text.slice(0, 950), score: Number(hit.score.toFixed(3)) }));
      let answer;
      if (!hits.length) {
        answer = 'I couldn’t find enough support for that question in the provided edition of the Bhagavad Gita. Try asking in a different way, or ask about karma, duty, the mind, or inner steadiness.';
      } else if (!process.env.OPENAI_API_KEY) {
        answer = 'I found relevant passages in your PDF. Add an OPENAI_API_KEY to your local .env file to enable a generated, conversational explanation; the source passages below are available now.';
      } else {
        const history = Array.isArray(req.body.history) ? req.body.history.slice(-6).map((item) => ({
          role: item?.role === 'assistant' ? 'assistant' : 'user',
          content: typeof item?.content === 'string' ? item.content.slice(0, 1400) : '',
        })).filter((item) => item.content) : [];
        answer = await generateAnswer(question, history, hits);
      }
      res.json({ answer, sources, aiConfigured: Boolean(process.env.OPENAI_API_KEY) });
    } catch (error) {
      console.error('Chat request failed:', error);
      res.status(500).json({ error: process.env.OPENAI_API_KEY ? 'The answer service could not complete this request. Check the server configuration and try again.' : 'The PDF could not be indexed. Check the server log for details.' });
    }
  });

  return app;
}

const app = createApp();
if (process.env.NODE_ENV === 'development') {
  const { createServer: createViteServer } = await import('vite');
  const vite = await createViteServer({ server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  app.use(express.static(path.join(root, 'dist')));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(root, 'dist', 'index.html')));
}

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`Gita chatbot listening on http://localhost:${port}`);
  getIndex().catch(() => {});
});
