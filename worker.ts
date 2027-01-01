// The API at Cloudflare (RFC 0094). Hono routes every address; there is no
// gate, because the bearer token is these routes' door.
import postgres from 'postgres'
import { createApi, type SignInConfig } from '@tekio/api'
import { brevo, readSettings } from '@tekio/signin'

interface Env { SIGNIN_DB?: { connectionString: string } }
let env: Env | undefined

/** Our own sign-in (RFC 0119), where SIGN_IN in wrangler.jsonc says "on".
 *  There it needs all of its settings: with one missing the Worker does not
 *  start, and Cloudflare keeps the version before it. */
function signIn(): SignInConfig | undefined {
  if (process.env.SIGN_IN !== 'on') return undefined
  const need = (name: string) => process.env[name] || (() => { throw new Error(`Sign-in: ${name} is missing`) })()
  return {
    settings: readSettings({
      hmacKeys: process.env.SIGNIN_HMAC_KEYS, databaseKey: process.env.SIGNIN_DATABASE_KEY, origins: process.env.SIGNIN_ORIGINS,
      passkeyDomain: process.env.SIGNIN_PASSKEY_DOMAIN, androidKeys: process.env.SIGNIN_ANDROID_KEYS,
    }),
    send: brevo(need('BREVO_API_KEY'), { name: 'Tekiō', email: need('SIGNIN_MAIL_FROM') }),
    // Written by Cloudflare over anything the client sent.
    addressHeader: 'cf-connecting-ip',
    // A connection belongs to one request here; Hyperdrive keeps the real ones.
    async database(use) {
      const at = env?.SIGNIN_DB?.connectionString
      if (!at) throw new Error('Sign-in: no database')
      const sql = postgres(at, { max: 1, fetch_types: false, connect_timeout: 5 })
      try {
        return await use(sql)
      } finally {
        await sql.end({ timeout: 1 }).catch(() => {})
      }
    },
  }
}

// Built while the Worker starts, not in the first request: the routes and their
// schemas are the slow part, and a request may compute for only 10 ms on
// Cloudflare's free plan. SUPABASE_URL and SUPABASE_ANON_KEY are the Worker's
// secrets; APP_ENV is set in wrangler.jsonc, and anything but "production" tags
// the rows it writes as staging's.
const api = createApi({
  supabaseUrl: process.env.SUPABASE_URL ?? '',
  anonKey: process.env.SUPABASE_ANON_KEY ?? '',
  origin: process.env.APP_ENV === 'production' ? null : 'staging',
  signIn: signIn(),
  // Supabase's logs keep the user agent, so they say which calls are ours.
  fetch: (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('User-Agent', 'tekio-api')
    return fetch(input, { ...init, headers })
  },
})

export default {
  async fetch(request: Request, bindings?: Env): Promise<Response> {
    env = bindings
    const url = new URL(request.url)
    if (url.protocol === 'http:' && url.hostname !== 'localhost') {
      url.protocol = 'https:'
      return Response.redirect(url.href, 308)
    }
    // Nothing here is for a search engine.
    if (url.pathname === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n')
    const found = await api.fetch(request)
    const answer = new Response(found.body, found)
    answer.headers.set('Strict-Transport-Security', 'max-age=63072000')
    return answer
  },
}
