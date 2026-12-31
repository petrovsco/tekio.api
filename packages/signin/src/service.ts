// What the sign-in's calls share (RFC 0119): the settings they work with, and
// the locks they take.
import type { TransactionSql } from 'postgres'
import type { HmacKeys } from './keys'
import type { SendMail } from './mail'

export interface Service {
  hmac: HmacKeys
  send: SendMail
  /** The app's own address, where the links in the emails lead. */
  site: string
  /** The domain passkeys belong to, and where one may answer from. */
  passkeys: { domain: string; sites: string[]; apps: string[] }
}

/** Holds everybody else who wants the same thing until this transaction ends.
 *  Always in this order, or two could wait for each other: the account, its
 *  addresses, the network, and only then any row. */
export const lock = (tx: TransactionSql, what: string) => tx`select pg_advisory_xact_lock(hashtextextended(${what}, 119))`

export async function lockAddresses(tx: TransactionSql, ...compared: string[]): Promise<void> {
  for (const address of [...new Set(compared)].sort()) await lock(tx, `address:${address}`)
}
