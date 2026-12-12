import type { AgentEvent, Conversation, ConversationDetail, DocumentInfo, RepoInfo } from './types';
import { getToken } from './firebase';

const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:3001';

/* ---------- identity ---------- */
function clientId(): string {
  try {
    let id = localStorage.getItem('agent-client-id');
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem('agent-client-id', id);
    }
    return id;
  } catch {
    return 'anonymous-browser';
  }
}

// Signed in: the token proves who you are. Otherwise a per-browser id (only used by the older SCOPE_CHATS mode).
async function authHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { 'x-client-id': clientId() };
  const token = await getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function unauthorized(): never {
  window.dispatchEvent(new Event('auth-required'));
  throw new Error('Please sign in again');
}

// Used by the start screen to wake a sleeping free-tier server (no sign-in needed for this call)
export async function pingServer(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/`, { signal: AbortSignal.timeout(8_000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      ...init,
      headers: { ...(await authHeaders()), ...(init?.headers as Record<string, string> | undefined) },
    });
  } catch {
    throw new Error('Cannot reach the backend. Is it running?');
  }

  if (res.status === 401) unauthorized();
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).message ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(detail || `Backend error (${res.status})`);
  }
  return res.json();
}

/* ---------- conversations ---------- */
export const listConversations = () => request<Conversation[]>('/conversations');

export const getConversation = (id: string) =>
  request<ConversationDetail>(`/conversations/${id}`);

export const deleteConversation = (id: string) =>
  request<{ ok: boolean }>(`/conversations/${id}`, { method: 'DELETE' });

/* ---------- documents ---------- */
export const listDocuments = () => request<DocumentInfo[]>('/documents');

export const deleteDocument = (source: string) =>
  request<{ ok: boolean }>(`/documents/${encodeURIComponent(source)}`, { method: 'DELETE' });

export function uploadDocument(file: File) {
  const form = new FormData();
  form.append('file', file);
  return request<{ source: string; status: string }>('/documents/upload', {
    method: 'POST',
    body: form,
  });
}

/* ---------- models ---------- */
export const listModels = () => request<{ default: string; models: string[] }>('/llm/models');

/* ---------- repos ---------- */
export const listRepos = () => request<RepoInfo[]>('/repos');

export const addRepo = (url: string) =>
  request<RepoInfo>('/repos', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });

export const deleteRepo = (id: number) =>
  request<{ ok: boolean }>(`/repos/${id}`, { method: 'DELETE' });

/* ---------- streaming chat (Server-Sent Events over fetch) ---------- */
export async function streamAgent(
  conversationId: string | null,
  message: string,
  onEvent: (event: AgentEvent) => void,
  signal: AbortSignal,
  model?: string,
  repoId?: number,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}/agent/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await authHeaders()) },
      body: JSON.stringify({ conversationId: conversationId ?? undefined, message, model, repoId }),
      signal,
    });
  } catch {
    if (signal.aborted) return;
    throw new Error('Cannot reach the backend. Is it running?');
  }

  if (res.status === 401) unauthorized();
  if (!res.ok || !res.body) {
    let detail = '';
    try {
      detail = (await res.json()).message ?? '';
    } catch {
      /* ignore */
    }
    throw new Error(detail || `Backend error (${res.status})`);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const line = block.split('\n').find((l) => l.startsWith('data: '));
        if (line) onEvent(JSON.parse(line.slice(6)) as AgentEvent);
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    throw err;
  }
}
