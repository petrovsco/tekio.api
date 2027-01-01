// What the owner is told about and can take back (RFC 0119, handover section
// 6). Each change has a key of its own, sent once, in the link of its email.
import type { Sql, TransactionSql } from 'postgres'
import { hashOf, isKey, newKey } from './keys'
import { Refusal } from './refusal'
import { lock, lockAddresses, type Service } from './service'

/** Notes a change and returns the key that takes it back. */
export async function noteChange(
  tx: TransactionSql, accountId: string, kind: 'new_device' | 'email' | 'passkey_added' | 'passkey_removed', old?: { typed: string; compared: string },
): Promise<string> {
  const key = newKey('undo')
  await tx`
    insert into signin.account_change (account_id, kind, old_typed, old_compared, undo_hash)
    values (${accountId}, ${kind}, ${old?.typed ?? null}, ${old?.compared ?? null}, ${hashOf(key)})`
  return key
}

/** The key stands after the `#`, so it reaches no server's log. */
export const undoLink = ({ site }: Service, key: string): string => `${site}/undo#${key}`

/** Whether an account can still come back to this address. Its own account may
 *  have it, nobody else. */
export async function isHeld(tx: TransactionSql, compared: string, accountId?: string): Promise<boolean> {
  const held = await tx`
    select 1 from signin.account_change
    where old_compared = ${compared} and undone_at is null and expires_at > now()
      and account_id is distinct from ${accountId ?? null}::uuid limit 1`
  return held.length > 0
}

/** "It was not me": takes a change back with every later one, removes the
 *  passkeys of the week before it, and signs every device out. Needs no
 *  session, because the owner may not have one any more. A removed passkey stays
 *  removed: a code always works, and it may be the thief who holds that one.
 *  Returns the address the account has from now on, where the link was sent. */
export async function undo(sql: Sql, key: string): Promise<{ email: string }> {
  if (!isKey('undo', key)) throw new Refusal('UNDO_ENDED')
  const standing = (on: Sql | TransactionSql) => on<{ id: string; account_id: string; compared: string }[]>`
    select c.id::text, c.account_id, e.compared from signin.account_change c join signin.account_email e using (account_id)
    where c.undo_hash = ${hashOf(key)} and c.undone_at is null and c.expires_at > now()`
  const [seen] = await standing(sql)
  if (!seen) throw new Refusal('UNDO_ENDED')

  return sql.begin(async tx => {
    await lock(tx, `account:${seen.account_id}`)
    // Again, now that nobody else can change the account.
    const [change] = await standing(tx)
    if (!change) throw new Refusal('UNDO_ENDED')
    // Back to before the first of them. A later link leads to an address that
    // may be the thief's, so those end here too.
    const [before] = await tx<{ old_typed: string; old_compared: string }[]>`
      select old_typed, old_compared from signin.account_change
      where account_id = ${change.account_id} and id >= ${change.id}::bigint and kind = 'email' and undone_at is null
      order by id limit 1`
    await lockAddresses(tx, change.compared, ...(before ? [before.old_compared] : []))
    if (before) {
      await tx`
        update signin.account_email set typed = ${before.old_typed}, compared = ${before.old_compared}, verified_at = now()
        where account_id = ${change.account_id}`
    }
    // Those made before this change too: a thief makes one first, and the
    // owner may press only the last link.
    await tx`
      delete from signin.passkey where account_id = ${change.account_id} and created_at > (
        select created_at - interval '7 days' from signin.account_change where id = ${change.id}::bigint)`
    await tx`
      update signin.account_change set undone_at = now()
      where account_id = ${change.account_id} and id >= ${change.id}::bigint and undone_at is null`
    await tx`
      update signin.session set ended_at = now(), ended_why = 'undone' where account_id = ${change.account_id} and ended_at is null`
    await tx`insert into signin.security_event (account_id, kind) values (${change.account_id}, 'undone')`
    const [{ typed }] = await tx<{ typed: string }[]>`select typed from signin.account_email where account_id = ${change.account_id}`
    return { email: typed }
  })
}
