// Where to go after signing in. The route guard remembers the page the user wanted in the router's
// navigation state (not in the URL), and this decides whether that value may be used. Only a path
// inside the app (`/app/...` or `/portal/...`), made of printable ASCII, is accepted; anything else,
// including a `//host` or a `\` path, goes to `/`.

export interface RememberedTarget {
  readonly from: string
}

const SAFE_TARGET = /^\/(app|portal)\/[\x21-\x7e]*$/

export function targetFrom(state: unknown): string {
  if (typeof state !== 'object' || state === null || !('from' in state)) return '/'
  const { from } = state as { from: unknown }
  if (typeof from !== 'string' || !SAFE_TARGET.test(from) || from.includes('\\') || from.startsWith('//')) return '/'
  return from
}
