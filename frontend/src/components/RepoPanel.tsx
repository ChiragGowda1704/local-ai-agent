import { useCallback, useEffect, useRef, useState } from 'react';
import { addRepo, deleteRepo, listRepos } from '../api';
import type { RepoInfo } from '../types';

export interface SelectedRepo {
  id: number;
  label: string;
  url: string;
}

interface Props {
  selectedId: number | null;
  onSelect: (repo: SelectedRepo | null) => void;
  disabled?: boolean;
  onToast: (text: string, kind: 'ok' | 'error') => void;
}

export default function RepoPanel({ selectedId, onSelect, disabled, onToast }: Props) {
  const [repos, setRepos] = useState<RepoInfo[]>([]);
  const [adding, setAdding] = useState(false);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const prev = useRef<Map<number, string>>(new Map());

  const refresh = useCallback(async () => {
    try {
      const next = await listRepos();
      for (const r of next) {
        const was = prev.current.get(r.id);
        if (was === 'indexing' && r.status === 'ready') onToast(`${r.owner}/${r.name} is ready. Select it and ask away!`, 'ok');
        if (was === 'indexing' && r.status === 'failed') onToast(`${r.owner}/${r.name}: ${r.message}`, 'error');
        prev.current.set(r.id, r.status);
      }
      setRepos(next);
    } catch {
      /* the backend may be offline, ignore */
    }
  }, [onToast]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // poll while something is indexing
  const anyIndexing = repos.some((r) => r.status === 'indexing');
  useEffect(() => {
    if (!anyIndexing) return;
    const t = setInterval(refresh, 1500);
    return () => clearInterval(t);
  }, [anyIndexing, refresh]);

  useEffect(() => {
    if (adding) inputRef.current?.focus();
  }, [adding]);

  useEffect(() => {
    if (confirm === null) return;
    const t = setTimeout(() => setConfirm(null), 3000);
    return () => clearTimeout(t);
  }, [confirm]);

  async function submit() {
    const value = url.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      const repo = await addRepo(value);
      prev.current.set(repo.id, repo.status);
      setUrl('');
      setAdding(false);
      await refresh();
      onToast(`Indexing ${repo.owner}/${repo.name}…`, 'ok');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not add that repo', 'error');
    } finally {
      setBusy(false);
    }
  }

  async function reindex(r: RepoInfo) {
    try {
      prev.current.set(r.id, 'indexing');
      await addRepo(r.url);
      await refresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not re-index', 'error');
    }
  }

  async function remove(r: RepoInfo) {
    try {
      await deleteRepo(r.id);
      if (selectedId === r.id) onSelect(null);
      await refresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Could not delete', 'error');
    }
  }

  function choose(r: RepoInfo) {
    if (disabled) return onToast('Wait for the current answer to finish', 'error');
    if (r.status === 'indexing') return onToast('Still indexing, almost there…', 'ok');
    if (r.status === 'failed') return onToast(r.message || 'Indexing failed, try the ↻ button', 'error');
    onSelect(selectedId === r.id ? null : { id: r.id, label: `${r.owner}/${r.name}`, url: r.url });
  }

  return (
    <div className="repos">
      <div className="docs-head">
        <span>Repos</span>
        <button className="add-doc" onClick={() => setAdding((a) => !a)}>
          {adding ? 'Cancel' : '＋ Add'}
        </button>
      </div>

      {adding && (
        <div className="repo-add">
          <input
            ref={inputRef}
            className="repo-input"
            placeholder="github.com/owner/repo"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
            disabled={busy}
          />
          <button className="add-doc" onClick={submit} disabled={busy || !url.trim()}>
            {busy ? '…' : 'Index'}
          </button>
        </div>
      )}

      <div className="repo-list">
        {repos.map((r) => (
          <div key={r.id} className={`repo ${selectedId === r.id ? 'active' : ''} ${r.status}`} onClick={() => choose(r)}>
            <div className="repo-top">
              <span>{r.status === 'ready' ? '📦' : r.status === 'failed' ? '⚠️' : <span className="mini-spin" />}</span>
              <span className="repo-name" title={`${r.owner}/${r.name}`}>
                {r.owner}/{r.name}
              </span>
              {r.status !== 'indexing' && (
                <button
                  className="repo-btn"
                  title="Re-index"
                  onClick={(e) => {
                    e.stopPropagation();
                    reindex(r);
                  }}
                >
                  ↻
                </button>
              )}
              <button
                className={'del' + (confirm === r.id ? ' confirm' : '')}
                title="Remove repo"
                onClick={(e) => {
                  e.stopPropagation();
                  if (confirm === r.id) {
                    setConfirm(null);
                    remove(r);
                  } else {
                    setConfirm(r.id);
                  }
                }}
              >
                {confirm === r.id ? 'Delete?' : '×'}
              </button>
            </div>
            <div className="repo-meta">
              {r.status === 'ready'
                ? `${r.file_count} files · ${r.chunk_count} chunks${r.message && r.message !== 'Ready' ? ` · ${r.message}` : ''}`
                : r.message}
            </div>
            {r.status === 'indexing' && (
              <div className="bar">
                <i style={{ width: `${r.progress}%` }} />
              </div>
            )}
          </div>
        ))}
        {repos.length === 0 && !adding && <p className="empty-list">Paste a GitHub URL to chat with any codebase</p>}
      </div>
    </div>
  );
}
