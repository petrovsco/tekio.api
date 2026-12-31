// A real PostgreSQL for the sign-in's tests: tries, locks and renewals are
// about what happens at once, which no fake shows. SIGNIN_TEST_DATABASE_URL
// names one to use (a superuser's address, on a database that may be thrown
// away); without it a container is started, and removed at the end.
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import postgres from 'postgres'

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export const hasDatabase = (() => {
  if (process.env.SIGNIN_TEST_DATABASE_URL) return true
  try { docker('info'); return true } catch { return false }
})()
if (!hasDatabase) console.warn('The sign-in is NOT tested: no Docker, and no SIGNIN_TEST_DATABASE_URL.')

export async function startDatabase() {
  let url = process.env.SIGNIN_TEST_DATABASE_URL
  let container: string | undefined
  if (!url) {
    container = docker('run', '-d', '--rm', '-e', 'POSTGRES_PASSWORD=test', '-p', '127.0.0.1::5432',
      process.env.SIGNIN_TEST_IMAGE ?? 'postgres:17-alpine')
    url = `postgres://postgres:test@127.0.0.1:${docker('port', container, '5432/tcp').split(':').pop()}/postgres`
  }
  const root = postgres(url, { max: 4, onnotice: () => {} })
  // Over the network, not inside: the image restarts once while it sets up.
  for (let i = 0; ; i++) {
    try { await root`select 1`; break } catch (e) {
      if (i > 120) throw e
      await new Promise(r => setTimeout(r, 250))
    }
  }
  await root.unsafe('drop schema if exists signin cascade')
  for (const file of readdirSync('supabase/migrations').filter(f => /_sign_in(_\w+)?\.sql$/.test(f)).sort()) {
    await root.unsafe(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  }
  await root.unsafe(`alter role signin_service with password 'test'`)
  const service = new URL(url)
  service.username = 'signin_service'
  service.password = 'test'
  const sql = postgres(service.href, { max: 4, fetch_types: false })
  return {
    /** As the sign-in's own role. */
    sql,
    /** As the API connects: one connection to a request, so a call that waits
     *  for a second one inside its transaction hangs here too. */
    async connect<T>(use: (sql: postgres.Sql) => Promise<T>): Promise<T> {
      const one = postgres(service.href, { max: 1, fetch_types: false })
      try { return await use(one) } finally { await one.end({ timeout: 1 }) }
    },
    /** As the owner, to look and to turn the clock back. */
    root,
    async stop() {
      await Promise.all([sql.end(), root.end()])
      if (container) docker('rm', '-f', container)
    },
  }
}
