// Sessions (RFC 0119, handover section 4). A key is random and only its hash
// is stored, so a session is looked up on every request and ends at once.
import type { Sql, TransactionSql } from 'postgres'
import type { Asker } from './asker'
import { noteChange, undoLink } from './changes'
import { hashOf, newKey } from './keys'
import { copiedMail, newDeviceMail, type SendMail } from './mail'
import { Refusal } from './refusal'
import type { Service } from './service'

export interface Session {
  id: string
  accountId: string
  client: 'web' | 'app'
  /** Whether the client should ask for a new key now. */
  renewalDue: boolean
  /** Whether the person proved in the last 10 minutes that it is them. */
  fresh: boolean
  /** The hash of the device's key. */
  device: Buffer
}

type Proof = 'code' | 'passkey'

export async function openSession(tx: TransactionSql, accountId: string, device: Buffer, asker: Asker, proof: Proof): Promise<{ key: string }> {
  // One session a device: the one it had, whoever's it was, is over.
  await tx`update signin.session set ended_at = now(), ended_why = 'replaced' where device_hash = ${device} and ended_at is null`
  const [s] = await tx<{ id: string }[]>`
    insert into signin.session (account_id, client, device_hash, device_name, place, proof)
    values (${accountId}, ${asker.client}, ${device}, ${asker.deviceName}, ${asker.place}, ${proof}) returning id`
  const key = newKey(asker.client)
  await tx`insert into signin.session_key (hash, session_id, state) values (${hashOf(key)}, ${s.id}, 'current')`
  await tx`insert into signin.security_event (account_id, session_id, kind) values (${accountId}, ${s.id}, 'signed_in')`
  return { key }
}

type News = { to: string; undo: string } | null

/** Lets somebody who proved who they are into an account that is there already.
 *  A device it has not seen comes back as news, for its owner to be told. */
export async function enter(
  tx: TransactionSql, account: { id: string; typed: string }, device: Buffer, asker: Asker, proof: Proof,
): Promise<{ key: string; news: News }> {
  const seen = await tx`
    select 1 from signin.session
    where account_id = ${account.id} and device_hash = ${device} and ended_why is distinct from 'undone' limit 1`
  const { key } = await openSession(tx, account.id, device, asker, proof)
  return { key, news: seen.length ? null : { to: account.typed, undo: await noteChange(tx, account.id, 'new_device') } }
}

/** After the sign-in: the person is in, whether or not the email goes out. */
export async function tellOfDevice(it: Service, news: News, asker: Asker): Promise<void> {
  if (!news) return
  await it.send(newDeviceMail(news.to, asker, undoLink(it, news.undo)))
    .catch(e => console.error('Sign-in: a new device was not told about.', e instanceof Error ? e.message : ''))
}

interface Found {
  id: string; account_id: string; client: 'web' | 'app'; state: 'next' | 'current' | 'old'
  in_grace: boolean; due: boolean; stale_seen: boolean; fresh: boolean; device_hash: Buffer
}

const find = (sql: Sql | TransactionSql, hash: Buffer) => sql<Found[]>`
  select s.id, s.account_id, s.client, s.device_hash, k.state,
    coalesce(k.replaced_at > now() - interval '1 minute', false) as in_grace,
    k.state = 'current' and k.made_at < now() - interval '20 hours' as due,
    s.last_seen_at < now() - interval '1 hour' as stale_seen,
    s.proven_at > now() - interval '10 minutes' as fresh
  from signin.session_key k join signin.session s on s.id = k.session_id join signin.account a on a.id = s.account_id
  where k.hash = ${hash} and s.ended_at is null and a.status = 'active'
    and s.expires_at > now() and s.last_seen_at > now() - interval '90 days'`

/** Whose session a key belongs to. Refuses with SIGNED_OUT, and only then may
 *  an app sign itself out. */
export async function sessionOf(sql: Sql, send: SendMail, key: string): Promise<Session> {
  const hash = hashOf(key)
  let s: Found | undefined = (await find(sql, hash))[0]
  if (!s) throw new Refusal('SIGNED_OUT')

  if (s.state === 'next') {
    // Its first use makes it the current one. The session's row is held, so of
    // two first uses the second finds the work done.
    const { id } = s
    s = await sql.begin(async tx => {
      await tx`select 1 from signin.session where id = ${id} for update`
      const [now] = await find(tx, hash)
      if (now?.state === 'next') {
        await tx`update signin.session_key set state = 'old', replaced_at = now() where session_id = ${id} and state = 'current'`
        await tx`update signin.session_key set state = 'current', made_at = now() where hash = ${hash}`
        return { ...now, state: 'current' as const, due: false }
      }
      return now
    })
    if (!s) throw new Refusal('SIGNED_OUT')
  }

  if (s.state === 'old' && !s.in_grace) {
    // The new key is in use and the old one came back: two hold this session.
    await endCopied(sql, send, s.id)
    throw new Refusal('SIGNED_OUT')
  }
  if (s.stale_seen) await sql`update signin.session set last_seen_at = now() where id = ${s.id}`
  return { id: s.id, accountId: s.account_id, client: s.client, renewalDue: s.due, fresh: s.fresh, device: s.device_hash }
}

async function endCopied(sql: Sql, send: SendMail, id: string): Promise<void> {
  const [ended] = await sql<{ typed: string; device_name: string; place: string | null }[]>`
    with e as (
      update signin.session set ended_at = now(), ended_why = 'copied' where id = ${id} and ended_at is null returning *
    ), told as (
      insert into signin.security_event (account_id, session_id, kind) select account_id, id, 'session_copied' from e
    )
    select m.typed, e.device_name, e.place from e join signin.account_email m using (account_id)`
  // The session is over whether or not the email goes out.
  if (ended) await send(copiedMail(ended.typed, { deviceName: ended.device_name, place: ended.place })).catch(() => {})
}

/** A new key to follow the one in use, or null when it is not time. The one in
 *  use still works, so an answer lost on the way signs nobody out. */
export async function renewKey(sql: Sql, session: Session, key: string): Promise<{ key: string } | null> {
  return sql.begin(async tx => {
    await tx`select 1 from signin.session where id = ${session.id} for update`
    const [now] = await find(tx, hashOf(key))
    if (!now?.due) return null
    // Two tabs can ask at once, and the browser keeps whichever answer lands
    // last. A second key would kill the first, so the first stands for a minute.
    const waiting = await tx`
      select 1 from signin.session_key where session_id = ${now.id} and state = 'next' and made_at > now() - interval '1 minute'`
    if (waiting.length) return null
    const next = newKey(now.client)
    await tx`delete from signin.session_key where session_id = ${now.id} and state = 'next'`
    await tx`insert into signin.session_key (hash, session_id, state) values (${hashOf(next)}, ${now.id}, 'next')`
    return { key: next }
  })
}

export async function signOut(sql: Sql, session: Session): Promise<void> {
  await sql`
    with e as (
      update signin.session set ended_at = now(), ended_why = 'signed_out' where id = ${session.id} and ended_at is null returning *
    )
    insert into signin.security_event (account_id, session_id, kind) select account_id, id, 'signed_out' from e`
}

/** Ends one other device of the same account, or all the others. Needs only a
 *  session, so that it is quick when it matters. */
export async function endOthers(sql: Sql, session: Session, id?: string): Promise<void> {
  await sql`
    with e as (
      update signin.session set ended_at = now(), ended_why = 'ended_elsewhere'
      where account_id = ${session.accountId} and id <> ${session.id} and ended_at is null
        and (${id ?? null}::uuid is null or id = ${id ?? null}::uuid)
      returning *
    )
    insert into signin.security_event (account_id, session_id, kind) select account_id, id, 'ended_elsewhere' from e`
}

export interface Account {
  email: string
  devices: { id: string; name: string; place: string | null; signedInAt: string; lastSeenAt: string; thisOne: boolean }[]
  passkeys: { id: string; name: string; addedAt: string; lastUsedAt: string | null }[]
}

export async function accountOf(sql: Sql, session: Session): Promise<Account> {
  const [{ typed }] = await sql<{ typed: string }[]>`select typed from signin.account_email where account_id = ${session.accountId}`
  const devices = await sql<{ id: string; device_name: string; place: string | null; created_at: Date; last_seen_at: Date }[]>`
    select id, device_name, place, created_at, last_seen_at from signin.session
    where account_id = ${session.accountId} and ended_at is null and expires_at > now() and last_seen_at > now() - interval '90 days'
    order by last_seen_at desc`
  const passkeys = await sql<{ id: string; name: string; created_at: Date; last_used_at: Date | null }[]>`
    select id, name, created_at, last_used_at from signin.passkey where account_id = ${session.accountId} order by created_at`
  return {
    email: typed,
    devices: devices.map(d => ({
      id: d.id, name: d.device_name, place: d.place, thisOne: d.id === session.id,
      signedInAt: d.created_at.toISOString(), lastSeenAt: d.last_seen_at.toISOString(),
    })),
    passkeys: passkeys.map(p => ({
      id: p.id, name: p.name, addedAt: p.created_at.toISOString(), lastUsedAt: p.last_used_at?.toISOString() ?? null,
    })),
  }
}
