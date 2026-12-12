// Who owns the data? With sign-in on (FIREBASE_PROJECT_ID) it is the verified user id, which the server itself
// puts into the x-client-id header, so a visitor cannot fake it. SCOPE_CHATS=true is the older per-browser mode.
// Locally both are off, so one person sees everything.
export function ownerFrom(header?: string): string {
  const scoped = process.env.SCOPE_CHATS === 'true' || Boolean(process.env.FIREBASE_PROJECT_ID);
  if (!scoped) return '';
  const id = (header ?? '').trim();
  return /^[\w-]{8,128}$/.test(id) ? id : 'anonymous';
}
