import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { authEnabled, logOut, onUser } from '../firebase';

// Who you are, with a sign-out button (shown in the sidebar only when sign-in is on)
export default function AccountChip() {
  const [user, setUser] = useState<User | null>(null);

  useEffect(() => (authEnabled ? onUser(setUser) : undefined), []);

  if (!authEnabled || !user) return null;
  const guest = user.isAnonymous;
  const name = guest ? 'Guest' : user.displayName || user.email || 'Signed in';

  return (
    <div className="account">
      {user.photoURL && !guest ? (
        <img src={user.photoURL} alt="" referrerPolicy="no-referrer" />
      ) : (
        <span className="avatar">{name[0].toUpperCase()}</span>
      )}
      <div className="account-text">
        <b title={name}>{name}</b>
        <small>{guest ? 'Chats stay in this browser' : user.email}</small>
      </div>
      <button className="account-out" onClick={() => void logOut()}>
        {guest ? 'Sign in' : 'Sign out'}
      </button>
    </div>
  );
}
