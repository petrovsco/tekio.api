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
  const file = readdirSync('supabase/migrations').find(f => f.endsWith('_sign_in.sql'))!
  await root.unsafe('drop schema if exists signin cascade')
  await root.unsafe(readFileSync(`supabase/migrations/${file}`, 'utf8'))
  await root.unsafe(`alter role signin_service with password 'test'`)
  const service = new URL(url)
  service.username = 'signin_service'
  service.password = 'test'
  const sql = postgres(service.href, { max: 20, fetch_types: false })
  return {
    /** As the API connects. */
    sql,
    /** As the owner, to look and to turn the clock back. */
    root,
    async stop() {
      await Promise.all([sql.end(), root.end()])
      if (container) docker('rm', '-f', container)
    },
  }
}
