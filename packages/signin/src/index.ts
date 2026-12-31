// @tekio/signin — our own sign-in (RFC 0119): an emailed code and sessions the
// server can end. The API's routes stand on it; the rest of the API asks it
// one thing, whose session a request carries.
export { changeEmail, confirm, deleteAccount, sendChangeCode, sendConfirmCode } from './account'
export { undo } from './changes'
export { answerCode, sendCode } from './codes'
export { accountOf, endOthers, renewKey, sessionOf, signOut, type Session } from './sessions'
export { browserName, plainWords, type Asker } from './asker'
export { databaseTokens, isKey, newKey } from './keys'
export { brevo, type SendMail } from './mail'
export {
  addPasskey, confirmWithPasskey, removePasskey, renamePasskey, signInWithPasskey, startConfirm, startPasskey, startSignIn,
} from './passkeys'
export { Refusal } from './refusal'
export type { Service } from './service'
export { readSettings, type Settings } from './settings'
