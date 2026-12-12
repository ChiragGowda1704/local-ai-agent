import { Fragment, useEffect, useState, type ReactNode } from 'react';
import type { User } from 'firebase/auth';
import { pingServer } from '../api';
import { authEnabled, logOut, onUser, signInAsGuest, signInWithGoogle } from '../firebase';
import Orb from './Orb';

function friendly(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return '';
  if (code === 'auth/popup-blocked') return 'Your browser blocked the sign-in popup. Allow popups for this site and try again.';
  if (code === 'auth/unauthorized-domain') {
    return 'This website is not authorized yet. In Firebase: Authentication, Settings, Authorized domains.';
  }
  if (code === 'auth/operation-not-allowed') return 'That sign-in method is not enabled in Firebase yet.';
  return 'Sign-in failed. Please try again.';
}

// Shown before the app: sign-in, plus a friendly message while a sleeping free-tier server wakes up
export default function AuthGate({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(authEnabled ? undefined : null);
  const [serverUp, setServerUp] = useState(false);
  const [gaveUp, setGaveUp] = useState(false);
  const [wakeRun, setWakeRun] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // who is signed in (restored from the browser's saved session)
  useEffect(() => {
    if (!authEnabled) return;
    return onUser(setUser);
  }, []);

  // wake the server in the background while the person signs in
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setGaveUp(false);
      for (let attempt = 0; attempt < 40 && !cancelled; attempt++) {
        if (await pingServer()) {
          if (!cancelled) setServerUp(true);
          return;
        }
        await new Promise((r) => setTimeout(r, 3000));
      }
      if (!cancelled) setGaveUp(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [wakeRun]);

  // a rejected token sends you back to the sign-in screen
  useEffect(() => {
    const onAuthRequired = () => void logOut();
    window.addEventListener('auth-required', onAuthRequired);
    return () => window.removeEventListener('auth-required', onAuthRequired);
  }, []);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(friendly(e));
    } finally {
      setBusy(false);
    }
  }

  const card = (content: ReactNode, thinking = false) => (
    <div className="gate">
      <div className="gate-card">
        <Orb size={72} thinking={thinking} />
        <h1>Clank</h1>
        <p className="gate-tag">Less typing. More doing.</p>
        {content}
      </div>
    </div>
  );

  // 1. Firebase is restoring the saved session
  if (authEnabled && user === undefined) return card(<p className="gate-note">Connecting…</p>, true);

  // 2. Not signed in yet
  if (authEnabled && !user) {
    return card(
      <>
        <div className="gate-actions">
          <button className="gate-btn google" disabled={busy} onClick={() => void run(signInWithGoogle)}>
            <b>G</b> Continue with Google
          </button>
          <button className="gate-btn ghost" disabled={busy} onClick={() => void run(signInAsGuest)}>
            Continue as guest
          </button>
        </div>
        {error && <p className="gate-wrong">{error}</p>}
        <p className="gate-fine">
          Your chats and repos are private to you. Guests keep theirs in this browser only.
          {!serverUp && !gaveUp && ' The server is waking up in the background.'}
        </p>
      </>,
    );
  }

  // 3. Signed in (or no sign-in configured), waiting for the server
  if (!serverUp) {
    return card(
      gaveUp ? (
        <>
          <p className="gate-note">Can't reach the server right now.</p>
          <button className="gate-btn" onClick={() => setWakeRun((n) => n + 1)}>
            Try again
          </button>
        </>
      ) : (
        <p className="gate-note">
          Waking up the server… free hosting goes to sleep when nobody is around, so this can take up to a minute.
        </p>
      ),
      !gaveUp,
    );
  }

  // 4. In. The key makes the app start fresh when a different person signs in.
  return <Fragment key={user?.uid ?? 'local'}>{children}</Fragment>;
}
