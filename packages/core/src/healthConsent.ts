// The words a person agrees to before Tekiō keeps their health data, and the
// words for taking that back (RFC 0120). They live here, not in a client, so
// what the API records is exactly what was on the screen, on the web and on the
// phone alike.

export interface HealthConsentWords {
  /** What a yes is recorded under. */
  version: string
  title: string
  lines: string[]
  /** Beside the box, which is never ticked beforehand. */
  box: string
  /** Said before a yes is taken back, because that erases. */
  withdraw: { title: string; lines: string[] }
}

export interface HealthConsentView extends HealthConsentWords {
  /** The yes that stands for these words, or null. */
  given: { at: string } | null
}

/**
 * **A new `version` asks everyone again** at their next health entry, and is
 * for a change in what is kept or what it is used for. A clearer sentence that
 * promises the same keeps the version.
 *
 * Every line is a promise the code keeps: what counts as health data is in the
 * API's `consent.ts`, and what taking it back erases is the database function
 * `withdraw_health_consent`.
 */
export const HEALTH_CONSENT: HealthConsentWords = {
  version: '2026-12-31',
  title: 'Your health data',
  lines: [
    'Heart rate, heart rate variability, sleep, body weight, sauna, cold, blood donations and how you feel in the morning are health data. Tekiō keeps them only if you agree.',
    'They are used to show your readiness and what your training is missing. They are never sold and never used for ads.',
    'If you say no, your training log works without them. You can take a yes back at any time in Settings, which deletes them.',
  ],
  box: 'I agree that Tekiō keeps my health data and uses it for this.',
  withdraw: {
    title: 'Delete your health data?',
    lines: [
      'This takes back your yes and deletes your sleep, HRV, morning check-ins, body weight, sauna, cold and blood donations, and every heart rate in your sessions and your profile.',
      'Your training stays: lifts, mobility, and your cardio and sport sessions without a heart rate. This cannot be undone.',
      'Want to keep a copy? Export your data in Settings first.',
    ],
  },
}
