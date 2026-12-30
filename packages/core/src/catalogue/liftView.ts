// One lift as the log form needs it (RFC 0118 step 4): the past sessions its
// sets can be filled from (RFC 0117), what a new set has to beat to be a
// personal best, and its progress over time. Beside the catalogue because that
// says which lifts are holds.
import {
  MUSCLE_QUALITIES, classifyWeightSet, resolveExerciseAdaptation, type MuscleQuality,
} from '../adaptations'
import { fmtSet, isTimedSet } from '../sets'
import type { Adaptation, LiftSet, WeightEntry } from '../types'
import { fmtDate } from '../words'
import { isTimedName } from './exerciseCatalogue'

export const FILL_FROM = ['last', ...MUSCLE_QUALITIES, 'max_weight', 'max_volume'] as const
export type FillFrom = (typeof FILL_FROM)[number]

/** A past session the form's sets can be filled from. */
export interface LiftFill {
  from: FillFrom
  label: string
  /** The log entry: two ways to fill may be the same session. */
  id: string
  /** Its day inside a sentence: "yesterday", "8 Oct". */
  day: string
  sets: LiftSet[]
  /** The sets as printed: "60kg×8 · 60kg×7". */
  line: string
}

export interface LiftView {
  date: string
  exercise: string
  /** The last session first. Only what the log holds is offered: no strength
   *  session yet, no Strength. */
  fills: LiftFill[]
  /** The sets no other set beats. A new one is a personal best when none of
   *  these has both its load or more and its reps or more; a hold is held
   *  against holds only, by its seconds. */
  bests: LiftSet[]
  /** Oldest first, one point a session. A hold's progress is how long it
   *  lasted: it has no volume. */
  progress: { timed: boolean; points: { key: string; label: string; maxWeight: number; volume: number; longest: number }[] }
}

const QUALITY_LABEL: Record<MuscleQuality, string> = {
  strength: 'Strength', hypertrophy: 'Hypertrophy', muscular_endurance: 'Endurance', power: 'Power',
}

/** A tie goes to the narrower band. Hypertrophy's covers 5 to 30 reps, so it
 *  ties with strength on every set of 5; were a tie both, picking Hypertrophy
 *  after a 3 × 5 day would hand back the same 3 × 5. */
const TIE_ORDER: readonly MuscleQuality[] = ['power', 'strength', 'muscular_endurance', 'hypertrophy']

/** The one muscle-linked quality most of a session's sets trained, by the rep
 *  bands the Adaptations read uses; null when no set trained one. */
export function mainQuality(entry: WeightEntry, overrides?: Record<string, Adaptation>): MuscleQuality | null {
  const override = resolveExerciseAdaptation(entry.exercise, overrides)
  const hits = entry.sets.flatMap(s => classifyWeightSet(s, override))
  let best: MuscleQuality | null = null
  let most = 0
  for (const q of TIE_ORDER) {
    const n = hits.filter(h => h === q).length
    if (n > most) { best = q; most = n }
  }
  return best
}

/** Load times reps, a hold's none. */
const volume = (sets: LiftSet[]) => sets.reduce((a, s) => a + (isTimedSet(s) ? 0 : s.weight * s.reps), 0)
const heaviest = (sets: LiftSet[]) => Math.max(0, ...sets.map(s => s.weight))
/** The most reps done at the session's heaviest load: what parts two sessions
 *  with the same top weight. */
const repsAtTop = (sets: LiftSet[]) => {
  const top = heaviest(sets)
  return Math.max(0, ...sets.filter(s => s.weight === top).map(s => s.reps))
}
const longest = (sets: LiftSet[]) => Math.max(0, ...sets.map(s => s.seconds ?? 0))

/** The sessions a lift can be filled from, the last one first. A hold (RFC
 *  0107) has no volume and its best is the longest; a lift only ever done at
 *  bodyweight has neither a heaviest nor a biggest session. */
export function fillOptions(
  log: WeightEntry[], timed: boolean, overrides?: Record<string, Adaptation>,
): { from: FillFrom; label: string; entry: WeightEntry }[] {
  const past = log
    .filter(w => w.sets.length > 0 && w.sets.some(isTimedSet) === timed)
    .sort((a, b) => b.date.localeCompare(a.date))
  if (past.length === 0) return []

  const options: { from: FillFrom; label: string; entry: WeightEntry }[] = [{ from: 'last', label: 'Last', entry: past[0] }]
  for (const q of MUSCLE_QUALITIES) {
    const entry = past.find(w => mainQuality(w, overrides) === q)
    if (entry) options.push({ from: q, label: QUALITY_LABEL[q], entry })
  }
  // `past` is newest first, so a tie keeps the newer session.
  const best = (better: (a: WeightEntry, b: WeightEntry) => boolean) => past.reduce((a, b) => (better(b, a) ? b : a))
  if (timed) {
    options.push({ from: 'max_weight', label: 'Longest', entry: best((a, b) => longest(a.sets) > longest(b.sets)) })
  } else if (past.some(w => heaviest(w.sets) > 0)) {
    options.push({
      from: 'max_weight',
      label: 'Max weight',
      entry: best((a, b) => heaviest(a.sets) > heaviest(b.sets)
        || (heaviest(a.sets) === heaviest(b.sets) && repsAtTop(a.sets) > repsAtTop(b.sets))),
    })
    options.push({ from: 'max_volume', label: 'Max volume', entry: best((a, b) => volume(a.sets) > volume(b.sets)) })
  }
  return options
}

/** `a` is at least as good as `b`: its load and its reps, or its seconds. */
const matches = (a: LiftSet, b: LiftSet): boolean =>
  isTimedSet(a) === isTimedSet(b) && a.weight >= b.weight
  && (isTimedSet(a) ? a.seconds! >= b.seconds! : a.reps >= b.reps)

/**
 * The sets no other one beats. A personal best is measured, never estimated: a
 * new set is one when nothing already logged both matched its reps and matched
 * its load, and that is so exactly when none of these did. Repeating a set is
 * not a best; beating it at the same reps is, and so is holding the load for
 * more reps. Reps at bodyweight are no best at any count, so they are left out;
 * a bodyweight hold counts, by its seconds.
 */
export function bestSets(sets: LiftSet[]): LiftSet[] {
  const bests: LiftSet[] = []
  for (const s of sets) {
    if (!isTimedSet(s) && !(s.weight > 0)) continue
    if (bests.some(b => matches(b, s))) continue
    bests.splice(0, bests.length, ...bests.filter(b => !matches(s, b)), s)
  }
  return bests
}

/** `log` is every entry of the lift; `entry` the one being logged, which is
 *  neither its own "last" nor its own best but does show on its progress. */
export function liftView(
  rows: { log: WeightEntry[]; exerciseAdaptations: Record<string, Adaptation> }, exercise: string, date: string, entry?: string,
): LiftView {
  const oldestFirst = [...rows.log].sort((a, b) => a.date.localeCompare(b.date))
  const latest = oldestFirst.reduce<WeightEntry | undefined>((a, w) => (!a || w.date > a.date ? w : a), undefined)
  const timed = isTimedName(exercise) || !!latest?.sets.some(isTimedSet)
  const past = rows.log.filter(w => w.id !== entry)
  return {
    date,
    exercise,
    fills: fillOptions(past, timed, rows.exerciseAdaptations).map(f => ({
      from: f.from, label: f.label, id: f.entry.id, day: fmtDate(f.entry.date, date, { midSentence: true }),
      sets: f.entry.sets, line: f.entry.sets.map(fmtSet).join(' · '),
    })),
    bests: bestSets(past.flatMap(w => w.sets)),
    progress: {
      timed: rows.log.some(w => w.sets.some(isTimedSet)),
      points: oldestFirst.map(w => ({
        key: w.id,
        label: fmtDate(w.date, date, { year: 'never', relative: false }),
        maxWeight: Math.max(0, ...w.sets.map(s => s.weight)),
        volume: volume(w.sets),
        longest: longest(w.sets),
      })),
    },
  }
}
