import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import Markdown from 'react-markdown';
import {
  addRepo,
  deleteConversation,
  deleteDocument,
  getConversation,
  listConversations,
  listDocuments,
  listModels,
  listRepos,
  streamAgent,
  uploadDocument,
} from './api';
import type { Conversation, DocumentInfo, Step, UiMessage } from './types';
import NeuralBackground from './components/NeuralBackground';
import Orb from './components/Orb';
import RepoPanel, { type SelectedRepo } from './components/RepoPanel';
import AccountChip from './components/AccountChip';
import { citeComponents } from './components/citations';
import './App.css';

const MOBILE_BP = 860;

// Tool chips are shown live while Clank works. Set this to true to keep them after the answer too.
const SHOW_STEPS_AFTER_ANSWER = false;

// true when the app talks to a backend on this machine (not the hosted demo)
const IS_LOCAL = /localhost|127\.0\.0\.1/.test(import.meta.env.VITE_API_URL ?? 'http://localhost:3001');

const TOOL_META: Record<string, { icon: string; label: string }> = {
  calculator: { icon: '🧮', label: 'Calculator' },
  get_current_time: { icon: '🕒', label: 'Clock' },
  list_files: { icon: '📂', label: 'List files' },
  read_file: { icon: '📄', label: 'Read file' },
  search_documents: { icon: '🔎', label: 'Search docs' },
  web_search: { icon: '🌐', label: 'Web search' },
  search_code: { icon: '🔎', label: 'Search code' },
  grep_repo: { icon: '🧵', label: 'Grep' },
  read_repo_file: { icon: '📄', label: 'Read code' },
  list_repo_files: { icon: '��️', label: 'List files' },
};

const THEMES = [
  { id: 'violet', label: 'Violet', swatch: 'linear-gradient(135deg,#8b5cf6,#38bdf8)' },
  { id: 'cyan', label: 'Cyan', swatch: 'linear-gradient(135deg,#22d3ee,#34d399)' },
  { id: 'sunset', label: 'Sunset', swatch: 'linear-gradient(135deg,#fb923c,#f43f5e)' },
] as const;
type ThemeId = (typeof THEMES)[number]['id'];

const newId = () => crypto.randomUUID();
// ⚡ small and fast, 🧠 bigger and smarter
const speedIcon = (name: string) => {
  const m = name.match(/(\d+(?:\.\d+)?)b/i);
  return (m ? parseFloat(m[1]) : 7) <= 4 ? '⚡' : '🧠';
};
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
const docIcon = (name: string) => (/\.pdf$/i.test(name) ? '📕' : /\.md$/i.test(name) ? '📝' : '📄');

function loadTheme(): ThemeId {
  try {
    const saved = localStorage.getItem('agent-theme');
    if (THEMES.some((t) => t.id === saved)) return saved as ThemeId;
  } catch {
    /* ignore */
  }
  return 'violet';
}

function initialSidebarOpen(): boolean {
  if (window.innerWidth <= MOBILE_BP) return false;
  try {
    return localStorage.getItem('agent-sidebar') !== 'closed';
  } catch {
    return true;
  }
}

function SidebarIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M9 4v16" />
    </svg>
  );
}

/* ---------- tool chips ---------- */
function ToolTimeline({ steps }: { steps: Step[] }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <div className="timeline">
      <div className="chips-row">
        {steps.map((s, i) => {
          const meta = TOOL_META[s.tool] ?? { icon: '🛠️', label: s.tool };
          return (
            <button
              key={i}
              className={`tool-chip ${open === i ? 'open' : ''} ${s.running ? 'running' : ''}`}
              style={{ animationDelay: `${Math.min(i, 4) * 90}ms` }}
              onClick={() => setOpen(open === i ? null : i)}
            >
              {s.running ? <span className="mini-spin" /> : <span className="tool-icon">{meta.icon}</span>}
              <span>{meta.label}</span>
            </button>
          );
        })}
      </div>
      {open !== null && steps[open] && (
        <div className="tool-detail">
          <div>
            <span className="k">input</span>
            <code>{JSON.stringify(steps[open].args)}</code>
          </div>
          <div>
            <span className="k">output</span>
            <pre>{steps[open].running ? 'running…' : steps[open].result}</pre>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- assistant message ---------- */
function AssistantMessage({
  m,
  onGrow,
  repoUrl,
}: {
  m: UiMessage;
  onGrow: () => void;
  repoUrl?: string;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (m.streaming) onGrow();
  }, [m.content, m.steps, m.streaming, onGrow]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(m.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    } catch {
      /* ignore */
    }
  }

  const running = m.steps?.find((s) => s.running);
  const label = running ? `Using ${TOOL_META[running.tool]?.label ?? running.tool}…` : 'Thinking…';
  const showBubble = !!m.content || !m.streaming;

  return (
    <div className="msg assistant">
      <Orb size={30} thinking={!!m.streaming} />
      <div className="msg-body">
        {m.steps && m.steps.length > 0 && (m.streaming || SHOW_STEPS_AFTER_ANSWER) && <ToolTimeline steps={m.steps} />}

        {m.streaming && !m.content && (
          <div className="thinking-row">
            <span className="shimmer">{label}</span>
          </div>
        )}

        {showBubble && (
          <div className={`bubble assistant ${m.error ? 'error' : ''}`}>
            <div className="md">
              <Markdown components={citeComponents(repoUrl)}>
                {m.streaming ? m.content + '▍' : m.content}
              </Markdown>
            </div>
          </div>
        )}

        {!m.streaming && !m.error && m.content && (
          <div className="actions">
            <button className="ghost-btn" onClick={copy}>
              {copied ? '✓ Copied' : 'Copy'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- app ---------- */
export default function App() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(initialSidebarOpen);
  const [theme, setTheme] = useState<ThemeId>(loadTheme);
  const [uploading, setUploading] = useState(0);
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState<string>(() => {
    try {
      return localStorage.getItem('agent-model') ?? '';
    } catch {
      return '';
    }
  });
  const [repo, setRepo] = useState<SelectedRepo | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toast, setToast] = useState<{ id: number; text: string; kind: 'ok' | 'error' } | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const scrollToBottom = useCallback((smooth: boolean) => {
    bottomRef.current?.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'end' });
  }, []);

  // while streaming, only follow the text if the reader is already near the bottom
  const growScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el || el.scrollHeight - el.scrollTop - el.clientHeight < 140) scrollToBottom(false);
  }, [scrollToBottom]);

  const showToast = useCallback((text: string, kind: 'ok' | 'error') => {
    setToast({ id: Date.now(), text, kind });
  }, []);

  const refreshList = useCallback(async () => {
    try {
      setConversations(await listConversations());
    } catch {
      /* sidebar is optional */
    }
  }, []);

  const refreshDocs = useCallback(async () => {
    try {
      setDocuments(await listDocuments());
    } catch {
      /* optional */
    }
  }, []);

  const closeIfMobile = useCallback(() => {
    if (window.innerWidth <= MOBILE_BP) setSidebarOpen(false);
  }, []);

  const newChat = useCallback(() => {
    setActiveId(null);
    setMessages([]);
    closeIfMobile();
  }, [closeIfMobile]);

  const toggleSidebar = useCallback(() => setSidebarOpen((o) => !o), []);

  /* initial data */
  useEffect(() => {
    refreshList();
    refreshDocs();
    // the backend indexes the workspace in the background right after it starts
    const t = setTimeout(refreshDocs, 5000);
    return () => clearTimeout(t);
  }, [refreshList, refreshDocs]);

  useEffect(() => {
    scrollToBottom(true);
  }, [messages.length, scrollToBottom]);

  /* remember the sidebar state on desktop */
  useEffect(() => {
    if (window.innerWidth <= MOBILE_BP) return;
    try {
      localStorage.setItem('agent-sidebar', sidebarOpen ? 'open' : 'closed');
    } catch {
      /* ignore */
    }
  }, [sidebarOpen]);

  /* theme */
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('agent-theme', theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  /* available models */
  useEffect(() => {
    listModels()
      .then((r) => {
        setModels(r.models);
        setModel((cur) => (cur && r.models.includes(cur) ? cur : r.default));
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!model) return;
    try {
      localStorage.setItem('agent-model', model);
    } catch {
      /* ignore */
    }
  }, [model]);

  /* toast auto-hide */
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3800);
    return () => clearTimeout(t);
  }, [toast]);

  /* two-step delete resets after 3 seconds */
  useEffect(() => {
    if (!confirmKey) return;
    const t = setTimeout(() => setConfirmKey(null), 3000);
    return () => clearTimeout(t);
  }, [confirmKey]);

  /* cursor spotlight */
  useEffect(() => {
    let raf = 0;
    const onMove = (e: MouseEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        document.documentElement.style.setProperty('--mx', `${e.clientX}px`);
        document.documentElement.style.setProperty('--my', `${e.clientY}px`);
      });
    };
    window.addEventListener('mousemove', onMove);
    return () => {
      window.removeEventListener('mousemove', onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  /* keyboard shortcuts */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (!loading) newChat();
        inputRef.current?.focus();
      } else if (mod && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      } else if (e.key === '/' && document.activeElement?.tagName !== 'TEXTAREA' && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loading, newChat, toggleSidebar]);

  /* uploads */
  const uploadFiles = useCallback(
    async (files: File[]) => {
      const valid = files.filter((f) => /\.(txt|md|pdf)$/i.test(f.name));
      const skipped = files.length - valid.length;
      if (!valid.length) {
        showToast('Only .txt, .md and .pdf files are supported', 'error');
        return;
      }

      setUploading((n) => n + valid.length);
      let ok = 0;
      let lastError = '';
      for (const f of valid) {
        try {
          await uploadDocument(f);
          ok++;
        } catch (e) {
          lastError = errMsg(e);
        } finally {
          setUploading((n) => n - 1);
        }
      }
      await refreshDocs();

      if (lastError) showToast(`${lastError}${ok ? ` (${ok} added)` : ''}`, 'error');
      else showToast(`Added ${ok} document${ok > 1 ? 's' : ''}${skipped ? ` (${skipped} skipped)` : ''} 🎉`, 'ok');
    },
    [refreshDocs, showToast],
  );

  /* drag and drop anywhere on the page */
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');

    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      uploadFiles(Array.from(e.dataTransfer?.files ?? []));
    };

    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [uploadFiles]);

  function onPickFiles(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (files.length) uploadFiles(files);
  }

  async function removeDoc(source: string) {
    try {
      await deleteDocument(source);
      await refreshDocs();
      showToast(`Removed ${source}`, 'ok');
    } catch (e) {
      showToast(errMsg(e), 'error');
    }
  }

  /* conversations */
  async function openConversation(id: string) {
    setActiveId(id);
    setMessages([]);
    closeIfMobile();
    try {
      const detail = await getConversation(id);
      setMessages(
        detail.messages.map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          steps: m.steps ?? undefined,
        })),
      );
    } catch (err) {
      setMessages([{ id: newId(), role: 'assistant', content: errMsg(err), error: true }]);
    }
  }

  async function removeConversation(id: string, e: ReactMouseEvent) {
    e.stopPropagation();
    try {
      await deleteConversation(id);
      if (id === activeId) newChat();
      refreshList();
    } catch {
      /* ignore */
    }
  }

  // If the message contains a GitHub link, index that repo first (reusing it if it is already indexed)
  async function resolveRepo(
    content: string,
    patch: (fn: (m: UiMessage) => UiMessage) => void,
    signal: AbortSignal,
  ): Promise<SelectedRepo | null> {
    const m = content.match(
      /(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?=[\s/?#),]|$)/i,
    );
    if (!m) return repo;

    const owner = m[1];
    const name = m[2];
    const url = `https://github.com/${owner}/${name}`;
    if (repo && repo.url.toLowerCase() === url.toLowerCase()) return repo;

    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const find = async () =>
      (await listRepos()).find(
        (r) => r.owner.toLowerCase() === owner.toLowerCase() && r.name.toLowerCase() === name.toLowerCase(),
      );

    let info = await find();
    if (!info || info.status === 'failed') {
      info = await addRepo(url);
      window.dispatchEvent(new Event('repos-changed'));
    }

    while (info.status === 'indexing') {
      if (signal.aborted) return repo;
      const shown = info;
      patch((msg) => ({
        ...msg,
        content: `Reading **${owner}/${name}**… ${shown.progress}%\n\n${shown.message}`,
      }));
      await sleep(1500);
      info = (await find()) ?? info;
    }
    if (info.status !== 'ready') throw new Error(info.message || 'Could not index that repository');
    window.dispatchEvent(new Event('repos-changed'));

    const selected: SelectedRepo = { id: info.id, label: `${info.owner}/${info.name}`, url: info.url };
    setRepo(selected);
    return selected;
  }

  /* sending (streaming) */
  async function send(text: string) {
    const content = text.trim();
    if (!content || loading) return;

    const assistantId = newId();
    const startedNew = activeId === null;

    setMessages((prev) => [
      ...prev,
      { id: newId(), role: 'user', content },
      { id: assistantId, role: 'assistant', content: '', steps: [], streaming: true },
    ]);
    setInput('');
    if (inputRef.current) inputRef.current.style.height = 'auto';
    setLoading(true);

    const patch = (fn: (m: UiMessage) => UiMessage) =>
      setMessages((prev) => prev.map((m) => (m.id === assistantId ? fn(m) : m)));

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const useRepo = await resolveRepo(content, patch, controller.signal);
      patch((m) => ({ ...m, content: '' }));

      await streamAgent(
        activeId,
        content,
        (ev) => {
          switch (ev.type) {
            case 'start':
              setActiveId(ev.conversationId);
              break;
            case 'token': {
              const t = ev.text;
              patch((m) => ({ ...m, content: m.content + t }));
              break;
            }
            case 'reset':
              patch((m) => ({ ...m, content: '' }));
              break;
            case 'tool_start': {
              const step: Step = { tool: ev.tool, args: ev.args, result: '', running: true };
              patch((m) => ({ ...m, steps: [...(m.steps ?? []), step] }));
              break;
            }
            case 'tool_end': {
              const { tool, result } = ev;
              patch((m) => {
                const steps = [...(m.steps ?? [])];
                for (let i = steps.length - 1; i >= 0; i--) {
                  if (steps[i].running && steps[i].tool === tool) {
                    steps[i] = { ...steps[i], result, running: false };
                    break;
                  }
                }
                return { ...m, steps };
              });
              break;
            }
            case 'done': {
              const { reply, steps, conversationId } = ev;
              patch((m) => ({ ...m, content: reply, steps, streaming: false }));
              setActiveId(conversationId);
              break;
            }
            case 'error': {
              const message = ev.message;
              patch((m) => ({
                ...m,
                content: message,
                error: true,
                streaming: false,
                steps: (m.steps ?? []).map((s) => ({ ...s, running: false })),
              }));
              // a failed first message leaves no saved chat behind
              if (startedNew) setActiveId(null);
              break;
            }
          }
        },
        controller.signal,
        model || undefined,
        useRepo?.id,
      );
    } catch (err) {
      patch((m) => ({ ...m, content: errMsg(err), error: true, streaming: false }));
    } finally {
      const aborted = controller.signal.aborted;
      patch((m) =>
        !m.streaming
          ? m
          : {
              ...m,
              streaming: false,
              steps: (m.steps ?? []).map((s) => ({ ...s, running: false })),
              ...(aborted
                ? { content: m.content ? `${m.content}\n\n*(stopped)*` : '*(stopped)*' }
                : m.content
                  ? {}
                  : { error: true, content: 'The connection closed unexpectedly.' }),
            },
      );
      abortRef.current = null;
      setLoading(false);
      refreshList();
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function onInput(e: ChangeEvent<HTMLTextAreaElement>) {
    setInput(e.target.value);
    e.target.style.height = 'auto';
    e.target.style.height = `${Math.min(e.target.scrollHeight, 160)}px`;
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  }

  const activeTitle = conversations.find((c) => c.id === activeId)?.title;

  return (
    <>
      <div className="bg-aurora" aria-hidden>
        <span />
        <span />
        <span />
      </div>
      <NeuralBackground active={loading} />
      <div className="spotlight" aria-hidden />

      {dragging && (
        <div className="drop-overlay">
          <div className="drop-card">
            <div className="drop-orb" />
            <h3>Drop to teach your agent</h3>
            <p>.txt · .md · .pdf</p>
          </div>
        </div>
      )}

      {toast && (
        <div key={toast.id} className={`toast ${toast.kind}`}>
          {toast.text}
        </div>
      )}

      <div className={`shell ${sidebarOpen ? 'sb-open' : 'sb-closed'}`}>
        <aside className="sidebar">
          <div className="brand">
            <Orb size={38} thinking={loading} />
            <div>
              <b>Clank</b>
              <small>Less typing. More doing.</small>
            </div>
          </div>

          <button className="new-chat" onClick={newChat} disabled={loading}>
            <span className="plus">＋</span>
            New chat
            <kbd>⌘K</kbd>
          </button>

          <div className="convos">
            {conversations.map((c, i) => (
              <div
                key={c.id}
                className={`convo ${c.id === activeId ? 'active' : ''}`}
                style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}
                onClick={() => !loading && openConversation(c.id)}
              >
                <span className="convo-title">{c.title}</span>
                <button
                  className={'del' + (confirmKey === 'chat:' + c.id ? ' confirm' : '')}
                  title="Delete chat"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (confirmKey === 'chat:' + c.id) {
                      setConfirmKey(null);
                      removeConversation(c.id, e);
                    } else {
                      setConfirmKey('chat:' + c.id);
                    }
                  }}
                >
                  {confirmKey === 'chat:' + c.id ? 'Delete?' : '×'}
                </button>
              </div>
            ))}
            {conversations.length === 0 && <p className="empty-list">Your chats will show up here</p>}
          </div>

          <RepoPanel selectedId={repo?.id ?? null} onSelect={setRepo} disabled={loading} onToast={showToast} />

          <div className="docs">
            <div className="docs-head">
              <span>Knowledge base</span>
              <button className="add-doc" onClick={() => fileInputRef.current?.click()}>
                ＋ Add
              </button>
              <input ref={fileInputRef} type="file" hidden multiple accept=".txt,.md,.pdf" onChange={onPickFiles} />
            </div>
            {uploading > 0 && (
              <div className="uploading">
                <span className="mini-spin" /> Indexing {uploading} file{uploading > 1 ? 's' : ''}…
              </div>
            )}
            <div className="doc-list">
              {documents.map((d) => (
                <div className="doc" key={d.source}>
                  <span className="doc-icon">{docIcon(d.source)}</span>
                  <span className="doc-name" title={d.source}>
                    {d.source}
                  </span>
                  <small>{d.chunk_count}</small>
                  <button
                    className={'del' + (confirmKey === 'doc:' + d.source ? ' confirm' : '')}
                    title="Remove document"
                    onClick={() => {
                      if (confirmKey === 'doc:' + d.source) {
                        setConfirmKey(null);
                        removeDoc(d.source);
                      } else {
                        setConfirmKey('doc:' + d.source);
                      }
                    }}
                  >
                    {confirmKey === 'doc:' + d.source ? 'Delete?' : '×'}
                  </button>
                </div>
              ))}
              {documents.length === 0 && <p className="empty-list">Drop .txt, .md or .pdf files anywhere</p>}
            </div>
          </div>

          <AccountChip />

          <div className="sidebar-foot">
            <div className="themes">
              {THEMES.map((t) => (
                <button
                  key={t.id}
                  title={t.label}
                  className={`swatch ${theme === t.id ? 'on' : ''}`}
                  style={{ background: t.swatch }}
                  onClick={() => setTheme(t.id)}
                />
              ))}
            </div>
            <span className="status">
              <i /> {IS_LOCAL ? 'running locally' : 'live demo'}
            </span>
          </div>
        </aside>

        {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}

        <section className="main">
          <header className="topbar">
            <button className="toggle-btn" onClick={toggleSidebar} title="Toggle sidebar (⌘B)" aria-label="Toggle sidebar">
              <SidebarIcon />
            </button>
            {activeTitle && <h2>{activeTitle}</h2>}
            {repo && (
              <span className="repo-pill" title="Chatting about this repository">
                📦 {repo.label}
                <button onClick={() => setRepo(null)} aria-label="Leave repo mode">
                  ×
                </button>
              </span>
            )}
            {models.length > 1 && (
              <label className="model-pick" title="Switch model: ⚡ faster, 🧠 smarter">
                <select value={model} onChange={(e) => setModel(e.target.value)} disabled={loading}>
                  {models.map((name) => (
                    <option key={name} value={name}>
                      {speedIcon(name)} {name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </header>

          <div className="scroll" ref={scrollRef}>
            <div className="thread">
              {messages.length === 0 && (
                <div className="hero">
                  <Orb size={92} />
                  <span className="kicker">Meet Clank</span>
                  <h1>Less typing. More doing.</h1>
                  <p>
                    {IS_LOCAL
                      ? 'Ask me anything, from quick questions and code to your own documents. Paste a GitHub link to chat about any codebase. The AI runs on your machine, and the web is only searched when you need fresh facts. Drop a PDF anywhere to teach me something new.'
                      : 'Ask me anything, from quick questions and code to chatting about any GitHub repo: paste a link and I will read it. In this demo the AI runs on a hosted model, and the web is only searched when you need fresh facts. Run Clank locally to keep everything on your own machine.'}
                  </p>
                </div>
              )}

              {messages.map((m) =>
                m.role === 'user' ? (
                  <div key={m.id} className="msg user">
                    <div className="msg-body">
                      <div className="bubble user">{m.content}</div>
                    </div>
                  </div>
                ) : (
                  <AssistantMessage key={m.id} m={m} onGrow={growScroll} repoUrl={repo?.url} />
                ),
              )}
              <div ref={bottomRef} />
            </div>
          </div>

          <footer className="composer-wrap">
            <div className="composer-inner">
              <div className={`composer-box ${loading ? 'busy' : ''}`}>
                <textarea
                  ref={inputRef}
                  value={input}
                  onChange={onInput}
                  onKeyDown={onKeyDown}
                  placeholder="Ask Clank anything…"
                  rows={1}
                  disabled={loading}
                />
                {loading ? (
                  <button className="send stop" onClick={stop} title="Stop generating" aria-label="Stop generating">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                      <rect x="6" y="6" width="12" height="12" rx="2.5" />
                    </svg>
                  </button>
                ) : (
                  <button className="send" onClick={() => send(input)} disabled={!input.trim()} aria-label="Send">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 19V5M5 12l7-7 7 7" />
                    </svg>
                  </button>
                )}
              </div>
              <p className="kbd-hint">Enter to send · Shift+Enter for a new line · / to focus · ⌘K new chat · ⌘B sidebar</p>
            </div>
          </footer>
        </section>
      </div>
    </>
  );
}
