// Profile as it is printed (RFC 0118 step 4): what the max heart rate is and
// where it came from, the tracker's peak while it is on offer, and the three
// ways readiness can be measured. Moved out of the web app's Profile, sentence
// for sentence.
import { READINESS_METHODS, systemicReadiness, type ReadinessMethod, type SystemicReadiness } from './fusedRead'
import {
  formulaHrMax, hrMaxProposal, HR_MAX_FORMULA_INTERCEPT, HR_MAX_FORMULA_SLOPE, HR_MAX_WINDOW_MONTHS, observedHrMax,
} from './hrMax'
import type { UserProfile } from './shapes'
import type { CardioEntry, ReadinessInput, SleepEntry, SportEntry } from './types'
import { METHOD_NAME } from './readinessView'
import { fmtDate, METHOD_LABEL } from './words'

export interface ReadinessMethodRow {
  method: ReadinessMethod
  label: string
  /** What it asks of a person, and how certain it is. */
  needs: string
  /** The verdict reads it now, picked or not. */
  chosen: boolean
  /** Beside the label: the effort, or whether a watch is connected. */
  tag: { text: string; tone: 'ink' | 'signal' | 'plain' }
}

export interface ProfileView {
  date: string
  hrMax: {
    status: string
    birthDate: string | null
    /** The number the person set, for the form's field. */
    measured: number | null
    /** A higher peak the tracker repeated. Offered, never imposed: accepting it
     *  writes the number (roadmap 060). */
    proposal: { value: number; text: string } | null
  }
  readiness: {
    status: string
    /** Picked by the person; false reads the best method there is data for. */
    picked: boolean
    /** Best first. */
    methods: ReadinessMethodRow[]
    /** With overnight HRV chosen and nothing connected: how to connect. */
    connect: { text: string; sources: { name: string; state: string }[]; title: string; how: string } | null
  }
}

/** The order of certainty is the 0085 ranking
 *  (tekio.rfcs/grounding/0085-readiness-inputs.md). */
const METHOD_NEEDS: Record<ReadinessMethod, string> = {
  overnight_hrv: 'A watch or ring, synced each morning. Nothing to do, the most certain.',
  morning_hrv: 'One minute on waking with a phone-camera app or chest strap, then type the number.',
  check_in: 'How you feel, five quick questions. Less certain.',
}
const METHOD_COST: Record<ReadinessMethod, string> = { overnight_hrv: 'Synced', morning_hrv: '1 min', check_in: '5 taps' }

const CONNECT: ProfileView['readiness']['connect'] = {
  text: 'Connect a watch or ring and the first verdict comes after about three weeks of nights.',
  sources: [
    { name: 'Garmin', state: 'Daily sync' },
    { name: 'Oura, WHOOP, Apple Watch, Polar', state: 'Not yet' },
  ],
  title: 'How to connect Garmin',
  how: 'Garmin reaches Tekiō through a daily sync that is set up outside the app, on the account that runs it. '
    + 'Connecting from here is not built yet. Until a night arrives, Morning HRV or Check-in gives you a verdict.',
}

function readinessStatus(sys: SystemicReadiness): string {
  if (!sys.chosen) return 'Nothing to read yet. Pick a method below; the first verdict comes after a few weeks of readings.'
  const label = METHOD_NAME[sys.chosen]
  if (sys.chosen === 'overnight_hrv' && !sys.connected) return `No verdict yet: ${label} has no watch or ring connected.`
  const how = sys.picked ? 'picked by you' : 'the best you have data for'
  const progress = sys.progress && sys.progress.have < sys.progress.need
    ? ` Baseline: ${sys.progress.have} of ${sys.progress.need} readings, no verdict until then.`
    : ''
  return `Reading ${label}, ${how}.${progress}`
}

export function profileView(
  rows: { cardio: CardioEntry[]; sports: SportEntry[]; sleep: SleepEntry[]; readinessInputs: ReadinessInput[]; profile: UserProfile },
  date: string,
): ProfileView {
  const { profile } = rows
  const inSentence = (day: string) => fmtDate(day, date, { midSentence: true })

  const observed = observedHrMax(rows.cardio, rows.sports, date)
  const measured = profile.hrMaxSource != null ? profile.hrMaxStored : null
  const estimate = formulaHrMax(profile.birthDate, date)
  const from = measured !== null
    ? profile.hrMaxSource === 'tracker'
      ? `Using ${measured} bpm from your tracker${observed?.value === measured ? ` (${observed.label}, ${inSentence(observed.date)})` : ''}.`
      : `Using ${measured} bpm you typed.`
    : estimate !== null
      ? `Estimated ${estimate} bpm from your age (${HR_MAX_FORMULA_INTERCEPT} − ${HR_MAX_FORMULA_SLOPE} × age, about ±10 bpm for one person) — a tracker peak or a typed number replaces it.`
      : 'No number yet — add your birth date, or type a max heart rate from another device or a test.'
  const use = measured !== null || estimate !== null
    ? 'A typed average heart rate on a manual session is read against it; set the watch to it too.'
    : 'Until then a typed average heart rate on a manual session is not read.'
  const proposal = hrMaxProposal(observed, measured)

  const sys = systemicReadiness(rows.sleep, date, rows.readinessInputs, profile.readinessMethod)
  const tag = (m: ReadinessMethod): ReadinessMethodRow['tag'] =>
    m !== 'overnight_hrv' ? { text: METHOD_COST[m], tone: 'plain' }
      : sys.connected ? { text: 'Garmin', tone: 'ink' }
        : { text: 'Not connected', tone: sys.chosen === m ? 'signal' : 'plain' }

  return {
    date,
    hrMax: {
      status: `${from} ${use}`,
      birthDate: profile.birthDate,
      measured,
      proposal: proposal && {
        value: proposal.value,
        text: `Your tracker recorded ${proposal.value} bpm twice in the last ${HR_MAX_WINDOW_MONTHS} months (${proposal.label}, ${inSentence(proposal.date)}).`,
      },
    },
    readiness: {
      status: readinessStatus(sys),
      picked: sys.picked,
      methods: READINESS_METHODS.map(method => ({
        method, label: METHOD_LABEL[method], needs: METHOD_NEEDS[method], chosen: sys.chosen === method, tag: tag(method),
      })),
      connect: sys.chosen === 'overnight_hrv' && !sys.connected ? CONNECT : null,
    },
  }
}
