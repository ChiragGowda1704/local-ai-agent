import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInAnonymously,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

// Without these variables the app runs without sign-in (your local setup)
export const authEnabled = Boolean(config.apiKey && config.projectId);
const auth = authEnabled ? getAuth(initializeApp(config)) : null;

export const signInWithGoogle = () => signInWithPopup(auth!, new GoogleAuthProvider());
export const signInAsGuest = () => signInAnonymously(auth!);
export const logOut = () => (auth ? signOut(auth) : Promise.resolve());
export const onUser = (callback: (user: User | null) => void) => onAuthStateChanged(auth!, callback);

// A fresh token for each request (the SDK renews it automatically)
export async function getToken(): Promise<string | null> {
  const user = auth?.currentUser;
  return user ? user.getIdToken() : null;
}
