// With SCOPE_CHATS=true every browser only sees its own chats (identified by an anonymous id the app sends).
// Locally the flag is off, so all your existing chats keep working.
export function ownerFrom(header?: string): string {
  if (process.env.SCOPE_CHATS !== 'true') return '';
  const id = (header ?? '').trim();
  return /^[\w-]{8,64}$/.test(id) ? id : 'anonymous';
}
