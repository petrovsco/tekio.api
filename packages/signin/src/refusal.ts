/** Why the sign-in says no. The app has its own words for each. */
export type RefusalCode =
  | 'EMAIL_NOT_VALID' | 'EMAIL_NOT_SENT' | 'TOO_MANY_CODES' | 'WRONG_CODE' | 'CODE_ENDED' | 'SIGNED_OUT' | 'NOT_ALLOWED'
  | 'FRESH_SIGN_IN_NEEDED' | 'EMAIL_TAKEN' | 'UNDO_ENDED' | 'PASSKEY_REFUSED' | 'TOO_MANY_PASSKEYS' | 'TOO_MANY_TRIES' | 'NAME_NOT_VALID'

const STATUS = {
  EMAIL_NOT_VALID: 400, WRONG_CODE: 400, PASSKEY_REFUSED: 400, NAME_NOT_VALID: 400, SIGNED_OUT: 401, NOT_ALLOWED: 403, FRESH_SIGN_IN_NEEDED: 403, EMAIL_TAKEN: 409,
  TOO_MANY_PASSKEYS: 409, CODE_ENDED: 410, UNDO_ENDED: 410, TOO_MANY_CODES: 429, TOO_MANY_TRIES: 429, EMAIL_NOT_SENT: 502,
} as const satisfies Record<RefusalCode, number>

export class Refusal extends Error {
  readonly code: RefusalCode
  readonly detail: { triesLeft?: number; waitSeconds?: number }
  constructor(code: RefusalCode, detail: { triesLeft?: number; waitSeconds?: number } = {}) {
    super(code)
    this.code = code
    this.detail = detail
  }
  get status() { return STATUS[this.code] }
}
