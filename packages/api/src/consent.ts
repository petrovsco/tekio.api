// Health data is kept only with the person's yes (RFC 0120). An entry that
// carries any is refused until then, with the code a client answers by asking
// and sending the same entry again. The training logs never ask.
import { createRoute, z } from '@hono/zod-openapi'
import type { HealthConsentView } from '@tekio/core'
import { json, failures } from './schemas'

/** What to say if the answer is no, short enough for a toast; null when an
 *  entry carries no health data. */
export type HealthIn<B> = (body: B) => string | null

/** A log that is health data whatever it says. */
export const allHealth = () => 'Not saved: Tekiō keeps health data only if you agree.'

/** A session is training until it carries a heart rate. */
export const heartRateIn: HealthIn<{ avgHr?: number }> = b =>
  b.avgHr == null ? null : 'Not saved. Take the heart rate out, or agree to keep it.'

/** Garmin sends heart rate and sleep. */
export const SYNC_NEEDS_CONSENT = 'Not synced: Garmin needs your yes.'

/** Thrown for such an entry; answered as `needsConsent` describes. */
export class ConsentNeeded extends Error {
  name = 'ConsentNeeded'
}

export const needsConsent = {
  403: json(
    'CONSENT_NEEDED: this is health data, and no yes stands. Show the words from GET /consent/health, and after a yes send the same request again.',
    z.object({
      error: z.string().openapi({ description: 'What to say if the answer is no.' }),
      code: z.literal('CONSENT_NEEDED'),
    }).openapi('ConsentNeeded'),
  ),
}

const Words = z.object({ title: z.string(), lines: z.array(z.string()) })

const HealthConsentBody = Words.extend({
  version: z.string().openapi({ description: 'Sent back with a yes, so what is recorded is what was read.' }),
  box: z.string().openapi({ description: 'Beside the box, which is never ticked beforehand.' }),
  withdraw: Words.openapi({ description: 'Said before a yes is taken back.' }),
  given: z.object({ at: z.string().openapi({ description: 'The moment of the yes, ISO 8601.' }) }).nullable()
    .openapi({ description: 'The yes that stands for these words, or null.' }),
}).openapi('HealthConsent') satisfies z.ZodType<HealthConsentView>

const path = '/consent/health'
const security = [{ bearer: [] }]
const tags = ['Consent']

export const healthConsentRoute = createRoute({
  method: 'get', path, security, tags,
  summary: 'The words of the consent to keep health data, and whether the person has agreed to them.',
  responses: { 200: json('The words, and the yes if there is one.', HealthConsentBody), ...failures },
})

export const giveHealthConsentRoute = createRoute({
  method: 'put', path, security, tags,
  summary: 'Agree to the words read. Agreeing twice is one yes. Words that have changed since are refused with a 400.',
  request: { body: { required: true, content: { 'application/json': { schema: z.object({ version: z.string().min(1) }) } } } },
  responses: { 200: json('The words, and the yes.', HealthConsentBody), ...failures },
})

export const withdrawHealthConsentRoute = createRoute({
  method: 'delete', path, security, tags,
  summary: 'Take the yes back. This erases every health reading, and cannot be undone; the training stays.',
  responses: { 204: { description: 'Taken back, and erased.' }, ...failures },
})
