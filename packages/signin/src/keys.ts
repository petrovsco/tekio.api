// The secrets of the sign-in (RFC 0119): random keys, what is stored of them,
// and the one-minute token the database reads who is asking from.
import { createECDH, createHash, createHmac, randomBytes, randomInt, timingSafeEqual, type webcrypto } from 'node:crypto'

/** Every kind of key starts with its kind and version, so a secret scanner
 *  knows one when it sees it, and one sent in the wrong place is refused. */
export const PREFIX = { web: 'tkw1_', app: 'tka1_', device: 'tkd1_', undo: 'tku1_' } as const

export const newKey = (kind: keyof typeof PREFIX): string => PREFIX[kind] + randomBytes(32).toString('base64url')

export const isKey = (kind: keyof typeof PREFIX, value: string | null | undefined): value is string =>
  !!value && value.startsWith(PREFIX[kind]) && /^[\w-]{43}$/.test(value.slice(PREFIX[kind].length))

/** What the database keeps of a key: 256 random bits need no slower hash. */
export const hashOf = (key: string): Buffer => createHash('sha256').update(key).digest()

/** 8 digits, every one of the hundred million equally likely. */
export const newCode = (): string => String(randomInt(0, 100_000_000)).padStart(8, '0')

/** The HMAC keys by number, newest first: `2:<new>,1:<old>`. A value made with
 *  an old one can still be checked while it is listed. */
export interface HmacKeys { newest: string; byNumber: Map<string, Buffer> }

const mac = (key: Buffer, parts: string[]) =>
  // Each part with its length, so no two lists of parts read the same.
  createHmac('sha256', key).update(parts.map(p => `${Buffer.byteLength(p)}:${p}`).join('')).digest()

export const hmacOf = (keys: HmacKeys, ...parts: string[]): string =>
  `${keys.newest}:${mac(keys.byNumber.get(keys.newest)!, parts).toString('base64url')}`

export function hmacMatches(keys: HmacKeys, stored: string, ...parts: string[]): boolean {
  const [number, value] = stored.split(':')
  const key = keys.byNumber.get(number)
  if (!key) return false
  const expected = Buffer.from(value, 'base64url')
  const made = mac(key, parts)
  return expected.length === made.length && timingSafeEqual(expected, made)
}

const b64 = (value: object | Uint8Array) =>
  Buffer.from(value instanceof Uint8Array ? value : JSON.stringify(value)).toString('base64url')
const ES256 = { name: 'ECDSA', hash: 'SHA-256' } as const

export type PrivateJwk = webcrypto.JsonWebKey & { kid: string }

/** Whether the public half belongs to the private one. Asked at the start: a
 *  mixed-up key would fail every request, those of Supabase's sign-in too. */
export function isKeyPair({ d, x, y }: PrivateJwk): boolean {
  try {
    const ecdh = createECDH('prime256v1')
    ecdh.setPrivateKey(Buffer.from(d!, 'base64url'))
    const point = ecdh.getPublicKey()
    return point.subarray(1, 33).toString('base64url') === x && point.subarray(33).toString('base64url') === y
  } catch {
    return false
  }
}

const ISSUER = 'tekio-signin'

/** Signs and knows again the token one request reaches the database with. It
 *  never leaves the server, so a minute is plenty. */
export function databaseTokens(jwk: PrivateJwk) {
  const curve = { name: 'ECDSA', namedCurve: 'P-256' }
  const pair = () => Promise.all([
    crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }, curve, false, ['sign']),
    crypto.subtle.importKey('jwk', { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }, curve, false, ['verify']),
  ])
  let keys: ReturnType<typeof pair> | undefined
  return {
    async sign(accountId: string): Promise<string> {
      const now = Math.floor(Date.now() / 1000)
      const head = `${b64({ alg: 'ES256', typ: 'JWT', kid: jwk.kid })}.${b64({
        iss: ISSUER, aud: 'authenticated', role: 'authenticated', sub: accountId, iat: now, exp: now + 60,
      })}`
      const [priv] = await (keys ??= pair())
      return `${head}.${b64(new Uint8Array(await crypto.subtle.sign(ES256, priv, Buffer.from(head))))}`
    },
    /** Whether the sign-in made the token. The name in it counts too: once the
     *  key is the project's own, Supabase signs its tokens with it as well, and
     *  those are for Supabase to accept. The dates are the caller's check. */
    async signed(token: string): Promise<boolean> {
      const parts = token.split('.')
      if (parts.length !== 3) return false
      const [, pub] = await (keys ??= pair())
      if (!(await crypto.subtle.verify(ES256, pub, Buffer.from(parts[2], 'base64url'), Buffer.from(`${parts[0]}.${parts[1]}`)))) return false
      return (JSON.parse(Buffer.from(parts[1], 'base64url').toString()) as { iss?: unknown }).iss === ISSUER
    },
  }
}
