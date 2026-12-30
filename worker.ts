// The API at Cloudflare (RFC 0094). Hono routes every address; there is no
// gate, because the bearer token is these routes' door.
import { createApi } from '@tekio/api'

// Built while the Worker starts, not in the first request: the routes and their
// schemas are the slow part, and a request may compute for only 10 ms on
// Cloudflare's free plan. SUPABASE_URL and SUPABASE_ANON_KEY are the Worker's
// secrets; APP_ENV is set in wrangler.jsonc, and anything but "production" tags
// the rows it writes as staging's.
const api = createApi({
  supabaseUrl: process.env.SUPABASE_URL ?? '',
  anonKey: process.env.SUPABASE_ANON_KEY ?? '',
  origin: process.env.APP_ENV === 'production' ? null : 'staging',
  // Supabase's logs keep the user agent, so they say which calls are ours.
  fetch: (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('User-Agent', 'tekio-api')
    return fetch(input, { ...init, headers })
  },
})

export default {
  async fetch(request: Request): Promise<Response> {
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
