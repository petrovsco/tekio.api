// The lifts there are to log (RFC 0118 step 4): every name with its other
// spellings, whether it is a hold, and the question asked of a name nothing
// knows; and, for one muscle, the lifts that feed it with what was last done.
// A client matches what is typed against these; which lift a typed name is
// filed under stays the API's word (resolveExerciseName).
import { normaliseExerciseName as key } from '../exerciseName'
import { muscleSources } from '../fusedRead'
import { isTimedSet } from '../sets'
import type { ExerciseAlias, ExerciseMuscleLink, LiftSet, PlannedExercise, WeightEntry } from '../types'
import { fmtDate, fmtSets } from '../words'
import { CATALOGUE_ALIASES, CATALOGUE_NAMES, EXERCISE_CATALOGUE, HOLD_NAMES, isTimedName, linksFor } from './exerciseCatalogue'
import { MOVEMENT_AREAS, type MovementArea } from './movementQuestion'

export interface LiftName {
  name: string
  /** Other spellings of it. A name wins over a spelling, and an earlier lift
   *  over a later one. */
  spellings: string[]
  /** A hold, logged in seconds (RFC 0107). */
  timed: boolean
  /** Why it is here: it was logged; it is one of the catalogue's; it is on
   *  file with the muscles it trains; only a spelling points at it; or it is
   *  only planned, or only known to be a hold. A picker does not offer the last
   *  two kinds, and a lift of the last kind is still asked its movement. */
  from: 'log' | 'catalogue' | 'file' | 'spelling' | 'named'
}

export interface LiftsView {
  date: string
  /** In the order a picker offers them: the lifts on file by name, then the
   *  rest of the catalogue by name, then the ones not offered. */
  lifts: LiftName[]
  /** Asked of a name no lift matches: which movement is it? */
  movements: MovementArea[]
}

/** Whether each lift is a hold: the catalogue's holds are; any other is what
 *  it was last logged as, or what it is planned as. */
function timedOf(weights: WeightEntry[], plans: PlannedExercise[]): (name: string) => boolean {
  const last = new Map<string, WeightEntry>()
  for (const w of weights) {
    const k = key(w.exercise)
    const have = last.get(k)
    if (!have || w.date > have.date) last.set(k, w)
  }
  const planned = new Map<string, PlannedExercise>()
  for (const p of plans) if (p.targets.length > 0 && !planned.has(key(p.exercise))) planned.set(key(p.exercise), p)
  return name => isTimedName(name)
    || (last.get(key(name))?.sets ?? planned.get(key(name))?.targets ?? []).some(isTimedSet)
}

export function liftsView(
  rows: { weights: WeightEntry[]; exerciseMuscles: ExerciseMuscleLink[]; aliases: ExerciseAlias[]; plans: PlannedExercise[] },
  date: string,
): LiftsView {
  const logged = new Set(rows.weights.map(w => w.exercise))
  // Lifts that train a muscle but were never logged are on offer too; rows
  // that only aid recovery, and ones with no muscle, are not lifts to log.
  const onFile = [...new Set([...logged, ...rows.exerciseMuscles.filter(l => l.contribution === 'stimulus').map(l => l.exercise)])].sort()
  const own = new Set(onFile.map(key))
  const catalogue = new Set(CATALOGUE_NAMES.map(key))
  const names = [...onFile, ...CATALOGUE_NAMES.filter(n => !own.has(key(n))).sort()]

  // The person's own spellings come first, then the shared ones, then the
  // catalogue's: where two say the same thing, the first is meant.
  const taken = new Set<string>()
  const spellings = new Map<string, { name: string; list: string[] }>()
  for (const a of [...rows.aliases, ...CATALOGUE_ALIASES]) {
    if (taken.has(key(a.alias))) continue
    taken.add(key(a.alias))
    const at = spellings.get(key(a.canonicalName)) ?? { name: a.canonicalName, list: [] }
    spellings.set(key(a.canonicalName), at)
    at.list.push(a.alias)
  }

  const timed = timedOf(rows.weights, rows.plans)
  const offered = new Set(names.map(key))
  // Nothing says which muscles these train, only how their sets are counted.
  const known = new Set([...offered, ...spellings.keys(), ...taken])
  const named = [...rows.plans.filter(p => p.targets.length > 0).map(p => p.exercise), ...HOLD_NAMES]
    .filter(n => !known.has(key(n)) && !!known.add(key(n)))
  const lift = (name: string, from: LiftName['from']): LiftName =>
    ({ name, spellings: spellings.get(key(name))?.list ?? [], timed: timed(name), from })
  return {
    date,
    lifts: [
      ...names.map(n => lift(n, logged.has(n) ? 'log' : catalogue.has(key(n)) ? 'catalogue' : 'file')),
      ...[...spellings].filter(([k]) => !offered.has(k)).map(([, s]) => lift(s.name, 'spelling')),
      ...named.map(n => lift(n, 'named')),
    ],
    movements: MOVEMENT_AREAS,
  }
}

/** One lift that feeds the muscle. */
export interface MuscleLift {
  name: string
  /** Under the name: "last 8 Oct · 3×8 @ 24 kg", or that it was never logged. */
  line: string
  /** Logged today already. */
  today: boolean
  timed: boolean
  /** What was last done, to start from; empty when never logged. */
  sets: LiftSet[]
}

export interface MuscleLiftsView {
  date: string
  muscle: string
  /** The ones logged, latest first, then the ones never logged that count for
   *  it, prime movers first. */
  lifts: MuscleLift[]
}

/** "today", "yesterday", or "last 8 Oct" — when a lift was last logged. */
const lastLogged = (day: string, date: string): string => {
  const when = fmtDate(day, date, { midSentence: true })
  return /^\d/.test(when) ? `last ${when}` : when
}

const fmtKg = (w: number): string => (w === 0 ? 'BW' : `${fmtSets(w)} kg`)

/** "3×8 @ 24 kg" for a uniform scheme, "3×45 s @ BW" for holds (RFC 0107);
 *  falls back to count + last set. */
function schemeLabel(sets: LiftSet[]): string {
  if (sets.length === 0) return '—'
  const [first] = sets
  const count = (s: LiftSet) => (isTimedSet(s) ? `${s.seconds} s` : `${s.reps}`)
  const uniform = sets.every(s => count(s) === count(first) && s.weight === first.weight)
  if (uniform) return `${sets.length}×${count(first)} @ ${fmtKg(first.weight)}`
  const last = sets[sets.length - 1]
  return `${sets.length} sets · last ${count(last)} @ ${fmtKg(last.weight)}`
}

/** What can be logged for one muscle, by its name on the body map. */
export function muscleLiftsView(
  rows: { weights: WeightEntry[]; exerciseMuscles: ExerciseMuscleLink[] }, muscle: string, date: string,
): MuscleLiftsView {
  const logged: MuscleLift[] = muscleSources(rows.weights, rows.exerciseMuscles, muscle, date).map(s => ({
    name: s.exercise,
    line: `${lastLogged(s.lastDate, date)} · ${schemeLabel(s.lastSets)}`,
    today: s.lastDate === date,
    timed: isTimedName(s.exercise) || s.lastSets.some(isTimedSet),
    sets: s.lastSets,
  }))
  const seen = new Set(logged.map(l => key(l.name)))
  const never = (names: { name: string; level: number }[]): MuscleLift[] => names
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name))
    .filter(n => !seen.has(key(n.name)) && !!seen.add(key(n.name)))
    .map(n => ({ name: n.name, line: 'not logged yet', today: false, timed: isTimedName(n.name), sets: [] }))
  const linked = never(rows.exerciseMuscles
    .filter(l => l.group === muscle && l.contribution === 'stimulus')
    .map(l => ({ name: l.exercise, level: l.level })))
  const catalogue = never(EXERCISE_CATALOGUE.flatMap(e => {
    const level = (linksFor(e) as Record<string, number | undefined>)[muscle]
    return level === undefined ? [] : [{ name: e.name, level }]
  }))
  return { date, muscle, lifts: [...logged, ...linked, ...catalogue] }
}
