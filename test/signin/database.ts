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

async function startServer() {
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
  return { url, root, remove: () => { if (container) docker('rm', '-f', container) } }
}

const migrations = () => readdirSync('supabase/migrations').filter(f => f.endsWith('.sql')).sort()
const migration = (file: string) => readFileSync(`supabase/migrations/${file}`, 'utf8')

export async function startDatabase() {
  const { url, root, remove } = await startServer()
  await root.unsafe('drop schema if exists signin cascade')
  for (const file of migrations().filter(f => /_sign_in(_\w+)?\.sql$/.test(f))) await root.unsafe(migration(file))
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
      remove()
    },
  }
}

/** What Supabase has before the first migration, as far as the migrations use it. */
const SUPABASE = `
  do $$ declare r text; begin
    foreach r in array array['anon', 'authenticated', 'service_role'] loop
      if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I', r); end if;
    end loop;
  end $$;
  create schema auth;
  create extension "uuid-ossp";
  create function auth.jwt() returns jsonb language sql stable as
    $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
  grant usage on schema public, auth to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;`

/** The product's own tables, from every migration but the sign-in's and the
 *  one that needs pg_cron, in a database made for this and dropped after. */
export async function startTables() {
  const { url, root, remove } = await startServer()
  const name = `tekio_test_${process.pid}_${Date.now()}`
  await root.unsafe(`create database ${name}`)
  const at = new URL(url)
  at.pathname = `/${name}`
  const sql = postgres(at.href, { max: 4, onnotice: () => {} })
  await sql.unsafe(SUPABASE)
  for (const file of migrations().filter(f => !/_sign_in(_\w+)?\.sql$|_dispatch_cron\.sql$/.test(f))) {
    await sql.begin(tx => tx.unsafe(migration(file)))
  }
  return {
    sql,
    /** As this person's token has the database see them; as nobody, without one. */
    as: <T>(userId: string | null, use: (tx: postgres.TransactionSql) => Promise<T>) => sql.begin(async tx => {
      await tx.unsafe(`set local role ${userId ? 'authenticated' : 'anon'}`)
      if (userId) await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, role: 'authenticated' })}, true)`
      return use(tx)
    }),
    async stop() {
      await sql.end()
      await root.unsafe(`drop database ${name}`)
      await root.end()
      remove()
    },
  }
}
