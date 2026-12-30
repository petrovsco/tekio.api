// @tekio/signin — our own sign-in (RFC 0119): an emailed code and sessions the
// server can end. The API's routes stand on it; the rest of the API asks it
// one thing, whose session a request carries.
export { answerCode, sendCode } from './codes'
export { accountOf, endOthers, renewKey, sessionOf, signOut, type Session } from './sessions'
export { browserName, plainWords, type Asker } from './asker'
export { databaseTokens, isKey, newKey } from './keys'
export { brevo, type SendMail } from './mail'
export { Refusal } from './refusal'
export { readSettings, type Settings } from './settings'
