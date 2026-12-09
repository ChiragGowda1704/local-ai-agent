import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { checkAuth, setPasscode } from '../api';
import Orb from './Orb';

type Phase = 'checking' | 'waking' | 'locked' | 'error' | 'ok';

// Shown before the app: wakes up a sleeping free-tier server (with a friendly message) and asks for the passcode
export default function AuthGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [code, setCode] = useState('');
  const [wrong, setWrong] = useState(false);
  const [busy, setBusy] = useState(false);
  const runId = useRef(0);

  const connect = useCallback(async () => {
    const id = ++runId.current;
    setPhase('checking');

    for (let attempt = 1; attempt <= 40; attempt++) {
      try {
        const result = await checkAuth();
        if (id !== runId.current) return;
        setPhase(result);
        return;
      } catch {
        if (id !== runId.current) return;
        if (attempt >= 2) setPhase('waking');
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
    if (id === runId.current) setPhase('error');
  }, []);

  useEffect(() => {
    void connect();
    const onAuthRequired = () => setPhase('locked');
    window.addEventListener('auth-required', onAuthRequired);
    return () => {
      runId.current++;
      window.removeEventListener('auth-required', onAuthRequired);
    };
  }, [connect]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setWrong(false);
    setPasscode(code.trim());
    try {
      const result = await checkAuth();
      if (result === 'ok') setPhase('ok');
      else setWrong(true);
    } catch {
      setWrong(true);
    } finally {
      setBusy(false);
    }
  }

  if (phase === 'ok') return <>{children}</>;

  return (
    <div className="gate">
      <div className="gate-card">
        <Orb size={72} thinking={phase === 'checking' || phase === 'waking'} />
        <h1>Clank</h1>
        <p className="gate-tag">Less typing. More doing.</p>

        {phase === 'checking' && <p className="gate-note">Connecting…</p>}

        {phase === 'waking' && (
          <p className="gate-note">
            Waking up the server… free hosting goes to sleep when nobody is around, so this can take up to a minute.
          </p>
        )}

        {phase === 'error' && (
          <>
            <p className="gate-note">Can't reach the server right now.</p>
            <button className="gate-btn" onClick={() => void connect()}>
              Try again
            </button>
          </>
        )}

        {phase === 'locked' && (
          <form className="gate-form" onSubmit={submit}>
            <input
              type="password"
              autoFocus
              placeholder="Passcode"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button className="gate-btn" disabled={busy || !code.trim()}>
              {busy ? '…' : 'Enter'}
            </button>
            {wrong && <p className="gate-wrong">That passcode didn't work.</p>}
          </form>
        )}
      </div>
    </div>
  );
}
