import { decodeProtectedHeader, importX509, jwtVerify } from 'jose';

export interface FirebaseUser {
  uid: string;
  email?: string;
  name?: string;
  anonymous: boolean;
}

// Google publishes the public keys that sign Firebase sign-in tokens
const CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';
let certs: { map: Record<string, string>; at: number } | null = null;

async function certFor(kid: string): Promise<string | undefined> {
  const age = certs ? Date.now() - certs.at : Infinity;
  // refresh hourly, or when an unknown key id shows up (at most once a minute)
  if (!certs || age > 3_600_000 || (!certs.map[kid] && age > 60_000)) {
    const res = await fetch(CERTS_URL, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Could not load signing keys (${res.status})`);
    certs = { map: (await res.json()) as Record<string, string>, at: Date.now() };
  }
  return certs.map[kid];
}

// Returns the signed-in user, or null if the token is missing, expired or fake
export async function verifyFirebaseToken(token: string, projectId: string): Promise<FirebaseUser | null> {
  try {
    const { kid } = decodeProtectedHeader(token);
    if (!kid) return null;
    const pem = await certFor(kid);
    if (!pem) return null;

    const key = await importX509(pem, 'RS256');
    const { payload } = await jwtVerify(token, key, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ['RS256'],
    });
    if (!payload.sub) return null;

    const firebase = payload.firebase as { sign_in_provider?: string } | undefined;
    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : undefined,
      name: typeof payload.name === 'string' ? payload.name : undefined,
      anonymous: firebase?.sign_in_provider === 'anonymous',
    };
  } catch {
    return null;
  }
}
