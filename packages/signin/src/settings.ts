// The settings of the sign-in. It does not start with one missing, too short
// or used twice: this code is public, so all its safety is in these.
import { isKeyPair, type HmacKeys, type PrivateJwk } from './keys'

export interface Settings {
  hmac: HmacKeys
  databaseKey: PrivateJwk
  /** The sites that may use the cookie, such as `https://app.example.com`. The
   *  first is the app's own, where the links in the emails lead. */
  origins: string[]
  /** The domain every passkey belongs to. Changing it loses them all. */
  passkeyDomain: string
  /** The Android apps that may use one, as a passkey names them. */
  androidApps: string[]
}

const fail = (what: string): never => { throw new Error(`Sign-in: ${what}`) }

/** `raw` as the environment holds it. Throws with the setting's name, never
 *  with its value. */
export function readSettings(raw: { hmacKeys?: string; databaseKey?: string; origins?: string; passkeyDomain?: string; androidKeys?: string }): Settings {
  const byNumber = new Map<string, Buffer>()
  const seen = new Set<string>()
  for (const entry of (raw.hmacKeys || fail('SIGNIN_HMAC_KEYS is missing')).split(',')) {
    const m = entry.trim().match(/^(\d+):([\w+/=-]+)$/) ?? fail('SIGNIN_HMAC_KEYS is not <number>:<base64>, …')
    const key = Buffer.from(m[2], 'base64')
    if (key.length < 32) fail(`HMAC key ${m[1]} is shorter than 32 bytes`)
    if (new Set(key).size < 8) fail(`HMAC key ${m[1]} is not random`)
    if (byNumber.has(m[1]) || seen.has(key.toString('hex'))) fail(`HMAC key ${m[1]} is there twice`)
    byNumber.set(m[1], key)
    seen.add(key.toString('hex'))
  }

  let jwk: PrivateJwk
  try {
    jwk = JSON.parse(raw.databaseKey || fail('SIGNIN_DATABASE_KEY is missing')) as PrivateJwk
  } catch (e) {
    throw e instanceof SyntaxError ? new Error('Sign-in: SIGNIN_DATABASE_KEY is not JSON') : e
  }
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256' || !jwk.d || !jwk.x || !jwk.y || !jwk.kid || !isKeyPair(jwk)) {
    fail('SIGNIN_DATABASE_KEY is not a private P-256 key with a kid')
  }
  if (seen.has(Buffer.from(jwk.d!, 'base64url').toString('hex'))) fail('one key is used for two things')

  const origins = (raw.origins || fail('SIGNIN_ORIGINS is missing')).split(',').map(o => o.trim())
  for (const o of origins) {
    let url: URL
    try { url = new URL(o) } catch { throw new Error('Sign-in: SIGNIN_ORIGINS holds something that is no address') }
    if (url.origin !== o || url.protocol !== 'https:') fail('SIGNIN_ORIGINS takes https origins with nothing after them')
  }
  // No default: whoever runs a copy of this has a domain of their own.
  const passkeyDomain = raw.passkeyDomain || fail('SIGNIN_PASSKEY_DOMAIN is missing')
  for (const o of origins) {
    if (!`.${new URL(o).hostname}`.endsWith(`.${passkeyDomain}`)) fail('SIGNIN_PASSKEY_DOMAIN is not the domain of every one of SIGNIN_ORIGINS')
  }
  const androidApps = (raw.androidKeys || '').split(',').map(k => k.trim()).filter(Boolean).map(k => {
    if (!/^[\w-]{43}$/.test(k)) fail('SIGNIN_ANDROID_KEYS takes SHA-256 fingerprints in base64url')
    return `android:apk-key-hash:${k}`
  })
  return { hmac: { newest: [...byNumber.keys()][0], byNumber }, databaseKey: jwk, origins, passkeyDomain, androidApps }
}
