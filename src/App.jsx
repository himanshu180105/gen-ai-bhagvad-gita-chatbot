import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown, ArrowUp, BookOpen, Check, ChevronDown, CircleHelp, Copy, Feather,
  History, Menu, MessageCircle, Plus, Search, Sparkles, X,
} from 'lucide-react';

const starters = [
  'How can I control my mind?',
  'What is Karma Yoga?',
  'How should I handle failure?',
  'Why focus on actions rather than results?',
  'How can I overcome fear?',
];

const welcome = 'Welcome, seeker! 🙏\n\nExplore the timeless wisdom of the Bhagavad Gita. Ask any question about life, karma, duty, or inner peace.';
const storageKey = 'bhagavad-gita-wisdom-chat-conversations-v1';

function newChat() {
  return { id: crypto.randomUUID(), title: 'New conversation', messages: [], updatedAt: Date.now() };
}

function readChats() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
    return Array.isArray(saved) && saved.length ? saved : [newChat()];
  } catch {
    return [newChat()];
  }
}

function MessageBody({ text }) {
  return <div className="message-copy">{text.split('\n').map((line, index) => line ? <p key={index}>{line}</p> : <div className="copy-gap" key={index} />)}</div>;
}

function SourceCards({ sources }) {
  if (!sources?.length) return null;
  return <details className="sources">
    <summary><BookOpen size={15} strokeWidth={1.8} /> <span>Passages from your edition</span><span className="source-count">{sources.length}</span><ChevronDown className="source-chevron" size={15} /></summary>
    <div className="source-list">
      {sources.map((source, index) => <article className="source-card" key={`${source.page}-${index}`}>
        <div className="source-meta"><span className="source-page">PDF page {source.page}</span>{source.verse && <span className="source-verse">Chapter · verse {source.verse}</span>}</div>
        <p>{source.text}</p>
      </article>)}
    </div>
  </details>;
}

function Message({ message, onCopy }) {
  const isUser = message.role === 'user';
  return <article className={`message-row ${isUser ? 'from-user' : 'from-assistant'}`}>
    {!isUser && <div className="avatar-small" aria-hidden="true">ॐ</div>}
    <div className="message-column">
      <div className="message-label">{isUser ? 'You' : 'Gita guide'}</div>
      <div className={`message-bubble ${isUser ? 'user-bubble' : 'assistant-bubble'}`}><MessageBody text={message.content} /></div>
      {!isUser && <>
        <SourceCards sources={message.sources} />
        <button className="copy-button" onClick={() => onCopy(message.content)}><Copy size={13} /> Copy answer</button>
      </>}
    </div>
  </article>;
}

export default function App() {
  const [session, setSession] = useState(() => {
    const chats = readChats();
    return { chats, activeId: chats[0].id };
  });
  const { chats, activeId } = session;
  const setChats = (update) => setSession((current) => ({ ...current, chats: typeof update === 'function' ? update(current.chats) : update }));
  const setActiveId = (id) => setSession((current) => ({ ...current, activeId: id }));
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [health, setHealth] = useState(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const inputRef = useRef(null);
  const endRef = useRef(null);
  const activeChat = chats.find((chat) => chat.id === activeId) || chats[0];
  const messages = activeChat?.messages || [];

  const orderedChats = useMemo(() => [...chats].sort((a, b) => b.updatedAt - a.updatedAt), [chats]);

  useEffect(() => { localStorage.setItem(storageKey, JSON.stringify(chats)); }, [chats]);
  useEffect(() => {
    fetch('/api/health').then((response) => response.json()).then(setHealth).catch(() => setHealth({ status: 'offline', message: 'Start the server to connect to the Gita PDF.' }));
  }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages, pending]);

  function updateActive(transform) {
    setChats((current) => current.map((chat) => chat.id === activeId ? transform(chat) : chat));
  }

  function createNewChat() {
    const chat = newChat();
    setChats((current) => [chat, ...current]);
    setActiveId(chat.id);
    setQuestion('');
    setMobileOpen(false);
    inputRef.current?.focus();
  }

  function chooseChat(id) {
    setActiveId(id);
    setMobileOpen(false);
  }

  async function ask(value = question) {
    const text = value.trim();
    if (!text || pending) return;
    const history = messages.slice(-8).map(({ role, content }) => ({ role, content }));
    const userMessage = { id: crypto.randomUUID(), role: 'user', content: text };
    updateActive((chat) => ({
      ...chat,
      title: chat.messages.length ? chat.title : text.slice(0, 42),
      messages: [...chat.messages, userMessage],
      updatedAt: Date.now(),
    }));
    setQuestion('');
    setPending(true);
    setNotice('');
    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: text, history }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Something went wrong. Please try again.');
      updateActive((chat) => ({
        ...chat,
        messages: [...chat.messages, { id: crypto.randomUUID(), role: 'assistant', content: data.answer, sources: data.sources }],
        updatedAt: Date.now(),
      }));
      setHealth((current) => ({ ...current, aiConfigured: data.aiConfigured }));
    } catch (error) {
      setNotice(error.message);
    } finally {
      setPending(false);
      inputRef.current?.focus();
    }
  }

  async function copyAnswer(value) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('Answer copied');
      window.setTimeout(() => setNotice(''), 1800);
    } catch {
      setNotice('Could not copy this answer');
    }
  }

  const pdfReady = health?.status === 'ready';

  return <div className="app-shell">
    {mobileOpen && <button className="mobile-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
    <aside className={`sidebar ${mobileOpen ? 'sidebar-open' : ''}`}>
      <div className="brand-lockup">
        <div className="brand-mark">ॐ</div>
        <div><div className="brand-name">Gita<span>Wisdom</span></div><div className="brand-caption">A space for reflection</div></div>
        <button className="icon-button mobile-close" aria-label="Close menu" onClick={() => setMobileOpen(false)}><X size={19} /></button>
      </div>

      <button className="new-chat-button" onClick={createNewChat}><Plus size={17} strokeWidth={2.1} /> New conversation</button>

      <div className="history-heading"><History size={14} /><span>Your conversations</span></div>
      <nav className="conversation-list" aria-label="Conversation history">
        {orderedChats.map((chat) => <button key={chat.id} className={`conversation-item ${chat.id === activeId ? 'conversation-active' : ''}`} onClick={() => chooseChat(chat.id)}>
          <MessageCircle size={15} strokeWidth={1.8} /><span>{chat.title}</span>
        </button>)}
      </nav>

      <div className="sidebar-bottom">
        <div className="edition-note"><div className="edition-icon"><BookOpen size={16} /></div><div><strong>Your edition</strong><span>Answers grounded in the Gita PDF</span></div></div>
        <div className="privacy-note"><span className="privacy-dot" /> Your API key stays on this server</div>
      </div>
    </aside>

    <main className="main-panel">
      <header className="topbar">
        <div className="topbar-left">
          <button className="icon-button menu-toggle" aria-label="Open navigation" onClick={() => setMobileOpen(true)}><Menu size={20} /></button>
          <div className="breadcrumbs"><span className="breadcrumb-main">The Bhagavad Gita</span><span className="breadcrumb-slash">/</span><span>Ask & reflect</span></div>
        </div>
        <div className={`status-pill ${pdfReady ? 'status-ready' : ''}`} title={health?.message || 'Checking the PDF index'}>
          <span className="status-dot" />{pdfReady ? 'Edition connected' : health?.status === 'offline' ? 'Server offline' : 'Preparing edition'}
        </div>
      </header>

      <div className={`conversation-area ${messages.length ? 'has-messages' : ''}`}>
        {!messages.length ? <section className="welcome-screen">
          <div className="welcome-eyebrow"><Sparkles size={14} /> TIMELESS WISDOM, FOR EVERYDAY LIFE</div>
          <h1>Find a little more<br /><span>clarity.</span></h1>
          <p className="welcome-copy">Welcome, seeker! 🙏<br />Explore the timeless wisdom of the Bhagavad Gita. Ask about life, karma, duty, or finding inner peace.</p>

          <div className="suggestion-heading"><span>A question to begin with</span><div className="suggestion-rule" /></div>
          <div className="suggestion-grid">
            {starters.map((starter, index) => <button key={starter} className="suggestion-card" onClick={() => ask(starter)}>
              <span className="suggestion-number">0{index + 1}</span><span>{starter}</span><ArrowUp size={15} className="suggestion-arrow" />
            </button>)}
          </div>
          <div className="welcome-footnote"><Feather size={14} /> Grounded in your edition, with care and context</div>
        </section> : <section className="message-feed" aria-live="polite">
          {messages.map((message) => <Message key={message.id} message={message} onCopy={copyAnswer} />)}
          {pending && <div className="message-row from-assistant"><div className="avatar-small">ॐ</div><div className="message-column"><div className="message-label">Gita guide</div><div className="typing-bubble"><span /><span /><span /><em>Reflecting on the text…</em></div></div></div>}
          <div ref={endRef} />
        </section>}
      </div>

      <footer className="composer-wrap">
        {notice && <div className="inline-notice" role="status">{notice}{notice === 'Answer copied' && <Check size={13} />}</div>}
        {health?.aiConfigured === false && health?.status === 'ready' && <div className="setup-note"><CircleHelp size={14} /> PDF search is ready. Add an API key in <code>.env</code> for generated answers.</div>}
        <form className="composer" onSubmit={(event) => { event.preventDefault(); ask(); }}>
          <textarea
            ref={inputRef}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); ask(); } }}
            placeholder="Ask what’s on your mind…"
            rows={1}
            maxLength={1200}
            aria-label="Ask a question about the Bhagavad Gita"
          />
          <div className="composer-bottom"><span className="composer-hint"><Search size={13} /> Answers are drawn from your PDF</span>
            <button type="submit" className="send-button" disabled={!question.trim() || pending} aria-label="Send question">{pending ? <span className="send-spinner" /> : <ArrowDown size={17} />}</button>
          </div>
        </form>
        <div className="composer-disclaimer">The Gita offers wisdom to reflect on, not a substitute for professional care.</div>
      </footer>
    </main>
  </div>;
}
