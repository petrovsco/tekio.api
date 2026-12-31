// The person's yes to keeping health data (RFC 0120): one row for each, written
// by two database functions and by nothing else, so a yes cannot be backdated.
import type { Db, WriteDb } from './db'

/** When the person said yes to these words, or null when no yes stands. */
export async function healthConsentGiven(db: Db, version: string): Promise<string | null> {
  const { data, error } = await db.client
    .from('health_consents').select('given_at').eq('user_id', db.userId).eq('version', version).is('ended_at', null).maybeSingle()
  if (error) throw error
  return data ? (data.given_at as string) : null
}

/** Records a yes to these words and returns when. */
export async function giveHealthConsent(db: WriteDb, version: string): Promise<string> {
  const { data, error } = await db.client.rpc('give_health_consent', { p_version: version, p_origin: db.origin })
  if (error) throw error
  return data as string
}

/** Takes the yes back and erases every health reading, all of it or none. */
export async function withdrawHealthConsent(db: Db): Promise<void> {
  const { error } = await db.client.rpc('withdraw_health_consent')
  if (error) throw error
}
