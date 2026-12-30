// The three reads' answers, field by field (RFC 0094), so a client generated
// from /api/openapi.json is typed all the way down. Each schema is declared as
// a `z.ZodType` of the core type it describes, so the build fails when a read
// gains a field the description lacks or changes one's type; the API tests
// check the other direction, that nothing a read returns goes undescribed.
import { z } from '@hono/zod-openapi'
import {
  CARDIO_LENSES, MUSCLE_QUALITIES, READINESS_METHODS, TIME_FRAMES, type Adaptation, type AdaptationSummary, type MuscleStatusRow,
  type MuscleState, type QualityState, type SystemicReadiness, type DonationStatus, type FusedVerdict,
  type ReadinessTrend, type TargetShape, type HomeRead, type AdaptationsRead, type ReadinessRead,
  type Gauge, type HomeView, type GateColumn, type MapCallout, type QualityTile, type FoldTile, type ZoneFill,
  type AdaptationsView, type QualityMap, type MuscleListRow, type HowToTrain, type SpectrumBand,
  type ReadinessView, type ReadinessLogRow, type TrendWords,
  type MuscleView, type MuscleDimension, type MuscleWeek, type QualityMixItem, type QualityView, type QualitySessionRow,
  type CardioView, type CardioSessionRow, type CardioProgressView, type CardioFrame, type CardioPoint,
  type MobilityView, type MobilitySessionRow, type StretchVolumeRow, type ProfileView, type ReadinessMethodRow,
  type WeightsView, type LiftRun, type OneRepMaxView, type FinishView,
} from '@tekio/core'
import {
  FILL_FROM, type WeekView, type LiftsView, type LiftName, type MovementArea, type MuscleLiftsView, type MuscleLift, type LiftView,
  type LiftFill,
} from '@tekio/core/catalogue'
import { LiftSetBody, Pattern } from './weights'

export const ADAPTATIONS = [
  'power', 'strength', 'hypertrophy', 'muscular_endurance', 'anaerobic_capacity', 'vo2max', 'endurance',
] as const satisfies readonly Adaptation[]

const days = (what: string) => z.number().nullable().openapi({ description: `Days since ${what}; null = never.` })
const Range = z.object({ low: z.number(), high: z.number() })
const GaugeShape: z.ZodType<Gauge> = z.object({
  side: z.enum(['below', 'inside', 'above']),
  at: z.number().openapi({ description: "The dot's place along the track, 0 to 1." }),
  normal: z.object({ from: z.number(), to: z.number() }).openapi({ description: "Where the person's normal lies on the same track." }),
}).openapi('Gauge')

const MuscleStateShape: z.ZodType<MuscleState> = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  leaf: z.boolean().openapi({ description: 'No other group names this one as its parent.' }),
  sets: z.number().openapi({ description: 'Level-weighted hard sets in the window.' }),
  daysSince: days('the last stimulus'),
  recovering: z.boolean().openapi({ description: 'Inside the recovery window after a real dose.' }),
  fillFraction: z.number().openapi({ description: 'Sets over the window target, uncapped: what the map colours by.' }),
}).openapi('MuscleState')

const QualityStateShape: z.ZodType<QualityState> = z.object({
  key: z.enum(['vo2max', 'endurance', 'anaerobic_capacity']),
  daysSince: days('the last qualifying session'),
  windowDays: z.number(),
  stale: z.boolean().openapi({ description: 'Past its detraining window, or never trained: reads as missing.' }),
}).openapi('QualityState')

const MuscleStatusRowShape: z.ZodType<MuscleStatusRow> = z.object({
  id: z.string(),
  name: z.string(),
  parentId: z.string().nullable(),
  sets: z.number(),
  aggSets: z.number().openapi({ description: 'The same, with the immediate children.' }),
  target: z.number(),
  status: z.enum(['on_track', 'needs_work', 'untouched']),
  fillFraction: z.number(),
  get children() { return z.array(MuscleStatusRowShape) },
}).openapi('MuscleStatusRow')

const Unit = z.enum(['sets', 'sessions', 'minutes'])

const AdaptationSummaryShape: z.ZodType<AdaptationSummary> = z.object({
  key: z.enum(ADAPTATIONS),
  volume: z.number().openapi({ description: 'Volume over the window, in `unit`.' }),
  unit: Unit,
  muscles: z.array(MuscleStatusRowShape),
  onTrack: z.number(),
  worked: z.number(),
  totalMuscles: z.number(),
  target: z.number().openapi({ description: 'Whole-body target over the window; 0 for a per-muscle quality.' }),
  met: z.boolean(),
}).openapi('AdaptationSummary')

const Coverage = z.record(z.enum(ADAPTATIONS), AdaptationSummaryShape)

const Band = z.enum(['low', 'moderate', 'ok'])
const Method = z.enum(READINESS_METHODS)

const SystemicReadinessShape: z.ZodType<SystemicReadiness> = z.object({
  readiness: z.number().nullable().openapi({ description: '0 to 100, 50 being the person’s own normal.' }),
  band: Band.nullable(),
  method: Method.nullable().openapi({ description: 'The method the verdict came from.' }),
  chosen: Method.nullable().openapi({ description: 'The method the person reads from.' }),
  picked: z.boolean().openapi({ description: 'Chosen in Profile, rather than picked automatically.' }),
  connected: z.boolean().openapi({ description: 'A watch or ring delivered HRV in the last 3 days.' }),
  awaitingInput: z.boolean(),
  progress: z.object({ have: z.number(), need: z.number() }).nullable()
    .openapi({ description: 'Readings toward the first verdict, while there is none.' }),
  z: z.number().nullable(),
  recent: z.number().nullable(),
  normal: Range.nullable(),
  gauge: GaugeShape.nullable(),
  notes: z.object({ restingHrAbove: z.number().nullable(), shortNight: z.number().nullable() }),
  sleepScore: z.number().nullable(),
  sleepScoreDate: z.string().nullable(),
  hrv: z.number().nullable(),
  hrvDate: z.string().nullable(),
}).openapi('SystemicReadiness')

const DonationStatusShape: z.ZodType<DonationStatus> = z.object({
  daysSince: days('the last full-blood donation'),
  acuteHold: z.boolean(),
  aerobicSuppressed: z.boolean(),
  eligibleInDays: z.number(),
}).openapi('DonationStatus')

const VerdictShape: z.ZodType<FusedVerdict> = z.object({
  mode: z.enum(['push', 'steady', 'hold']),
  cause: z.enum(['readiness', 'donation']).nullable(),
}).openapi('Verdict')

const TrendShape: z.ZodType<ReadinessTrend> = z.object({
  days: z.array(z.object({
    date: z.string(), single: z.number().nullable(), read: z.number().nullable(), printed: z.number().nullable(),
  })),
  normal: Range.nullable(),
  full: z.boolean(),
}).openapi('ReadinessTrend')

const TargetShapeShape: z.ZodType<TargetShape> = z.object({ unit: Unit, weekly: z.number() })

export const HomeBody: z.ZodType<HomeRead> = z.object({
  date: z.string(),
  muscles: z.array(MuscleStateShape),
  gaps: z.array(MuscleStateShape).openapi({ description: 'The muscles short of the map’s top band, largest gap first.' }),
  qualities: z.array(QualityStateShape),
  coverage: Coverage,
  readiness: SystemicReadinessShape,
  donation: DonationStatusShape,
  verdict: VerdictShape,
}).openapi('HomeRead')

export const AdaptationsBody: z.ZodType<AdaptationsRead> = z.object({
  date: z.string(),
  coverage: Coverage,
  quality: z.enum(MUSCLE_QUALITIES),
  shape: TargetShapeShape,
  muscles: z.array(MuscleStateShape),
  gaps: z.array(MuscleStateShape),
  qualities: z.array(QualityStateShape),
  liftingSets: z.number(),
  cardioSessions: z.number(),
  atThreshold: z.number(),
}).openapi('AdaptationsRead')

export const ReadinessBody: z.ZodType<ReadinessRead> = z.object({
  date: z.string(),
  readiness: SystemicReadinessShape,
  donation: DonationStatusShape,
  verdict: VerdictShape,
  trend: TrendShape.nullable(),
}).openapi('ReadinessRead')

// ── What Home prints (RFC 0096) ─────────────────────────────────────────────

const GateColumnShape: z.ZodType<GateColumn> = z.object({
  label: z.string(),
  value: z.string(),
  bar: z.enum(['fill', 'gauge']).openapi({ description: 'An amount out of 100 as a fill, or a reading as a dot on the person’s own normal.' }),
  pct: z.number().optional().openapi({ description: 'The fill’s amount, out of 100.' }),
  gauge: GaugeShape.nullable().optional()
    .openapi({ description: 'The gauge’s reading; null or absent draws the empty track.' }),
  tone: z.enum(['ink', 'mid', 'accent', 'off']),
  ask: z.boolean().optional().openapi({ description: 'A typed reading still to give today: the value reads as a prompt.' }),
  note: z.string().optional(),
}).openapi('GateColumn')

const ZoneFillShape: z.ZodType<ZoneFill> = z.object({
  muscle: z.string().openapi({ description: 'The zone, by the muscle the body map names it after.' }),
  step: (z.number().int().min(0).max(3) as unknown as z.ZodType<0 | 1 | 2 | 3>).nullable()
    .openapi({ description: '0 to 3 on the stimulus ramp; null on a day with no data at all.' }),
  recovering: z.boolean().openapi({ description: 'Drawn with the recovery hatch.' }),
  pick: z.string().openapi({ description: 'The muscle a tap on the zone opens.' }),
}).openapi('ZoneFill')

const MapCalloutShape: z.ZodType<MapCallout> = z.object({
  muscle: z.string(),
  rank: z.number().nullable().openapi({ description: '1 to 4, or null for the lighter unnumbered fifth.' }),
  label: z.string(),
  sub: z.string(),
}).openapi('MapCallout')

const QualityTileShape: z.ZodType<QualityTile> = z.object({
  key: z.enum(['vo2max', 'anaerobic_capacity', 'endurance']),
  name: z.string(),
  label: z.string().openapi({ description: 'What the square counts, for a screen reader.' }),
  note: z.string(),
  // Described as a whole number from 0 to 3, which the core's type spells out
  // as a union: a generated Kotlin client cannot take an enum of numbers.
  step: (z.number().int().min(0).max(3) as unknown as z.ZodType<0 | 1 | 2 | 3>).nullable()
    .openapi({ description: '0 to 3 on the stimulus ramp; null is white.' }),
  edge: z.enum(['blank', 'accent', 'ramp', 'ink']),
}).openapi('QualityTile')

const FoldTileShape: z.ZodType<FoldTile> = z.object({
  kind: z.enum(['weight', 'blood']),
  label: z.string(),
  value: z.string(),
  note: z.string(),
  accent: z.boolean(),
  logNote: z.string().nullable().openapi({ description: 'Said where the entry is logged: what it does to the reads.' }),
}).openapi('FoldTile')

export const HomeViewBody: z.ZodType<HomeView> = z.object({
  date: z.string(),
  windowDays: z.number().int(),
  zeroData: z.boolean(),
  readinessLabel: z.string(),
  verdict: z.object({ text: z.string(), sub: z.string() }),
  readiness: z.object({
    gated: z.boolean().openapi({ description: 'A held day: the card inverts to ink.' }),
    method: z.string().nullable(),
    band: z.string(),
    columns: z.array(GateColumnShape),
    note: z.string().nullable(),
    hint: z.string().nullable(),
  }),
  banner: z.string().nullable(),
  map: z.object({ muscles: z.array(MuscleStateShape), zones: z.array(ZoneFillShape), callouts: z.array(MapCalloutShape) }),
  plan: z.object({
    reached: z.array(z.string()).openapi({ description: 'The muscles to outline on the map.' }),
    line: z.string(),
  }).nullable().openapi({ description: 'The day’s plan still to log; null with none. A layer: the rest of the view is logged work only.' }),
  qualities: z.object({
    untouched: z.string().nullable().openapi({ description: 'The untouched names, printed in the accent.' }),
    short: z.string().nullable(),
    line: z.string().nullable().openapi({ description: 'The whole line, when neither half applies.' }),
  }),
  wholeBody: z.array(QualityTileShape),
  folds: z.array(FoldTileShape),
}).openapi('HomeView')

const Step = z.number().int().min(0).max(3) as unknown as z.ZodType<0 | 1 | 2 | 3>

const MuscleListRowShape: z.ZodType<MuscleListRow> = z.object({
  muscle: z.string(),
  step: Step.openapi({ description: '0 to 3 on the stimulus ramp.' }),
  value: z.string().openapi({ description: 'Sets in the window, as printed.' }),
  note: z.string().openapi({ description: '"recovering", "never", "today" or "4 d ago".' }),
  never: z.boolean().openapi({ description: 'Never trained: the note is printed in the accent.' }),
}).openapi('MuscleListRow')

const QualityMapShape: z.ZodType<QualityMap> = z.object({
  shapeLine: z.string(),
  muscles: z.array(MuscleStateShape),
  zones: z.array(ZoneFillShape),
  callouts: z.array(MapCalloutShape),
  list: z.object({ sub: z.string(), target: z.string(), rows: z.array(MuscleListRowShape) }),
}).openapi('QualityMap')

/** The three qualities the map cannot carry. */
export const WholeBody = z.enum(['anaerobic_capacity', 'vo2max', 'endurance'])

const SpectrumBandShape: z.ZodType<SpectrumBand> = z.object({
  key: WholeBody,
  step: Step.nullable().openapi({ description: '0 to 3 on the stimulus ramp; null before anything is logged.' }),
  edge: z.enum(['blank', 'accent', 'none']),
  sub: z.string(),
  threshold: z.string().nullable().openapi({ description: 'Endurance only: the sessions at threshold, as printed.' }),
}).openapi('SpectrumBand')

const HowToTrainShape: z.ZodType<HowToTrain> = z.object({
  title: z.string(),
  summary: z.string(),
  rows: z.array(z.object({ label: z.string(), value: z.string() })).openapi({ description: 'Load, reps, sets, rest and effort.' }),
  cue: z.string(),
  note: z.string().nullable().openapi({ description: 'What the map does not show about it.' }),
}).openapi('HowToTrain')

export const AdaptationsViewBody: z.ZodType<AdaptationsView> = z.object({
  date: z.string(),
  windowDays: z.number().int(),
  zeroData: z.boolean(),
  counts: z.string(),
  title: z.string(),
  sub: z.string(),
  maps: z.object({
    power: QualityMapShape, strength: QualityMapShape, hypertrophy: QualityMapShape, muscular_endurance: QualityMapShape,
  }).openapi({ description: 'One map per muscle-linked quality, so switching between them asks nothing more.' }),
  spectrum: z.array(SpectrumBandShape),
  howTo: z.object({
    qualities: z.object({
      power: HowToTrainShape, strength: HowToTrainShape, hypertrophy: HowToTrainShape, muscular_endurance: HowToTrainShape,
      anaerobic_capacity: HowToTrainShape, vo2max: HowToTrainShape, endurance: HowToTrainShape,
    }),
    principle: z.string(),
    credit: z.string(),
  }).openapi({ description: 'How to train each adaptation: fixed copy, the same on every day.' }),
}).openapi('AdaptationsView')

const TrendWordsShape: z.ZodType<TrendWords> = z.object({
  title: z.string(),
  span: z.string(),
  singleName: z.string(),
  lineName: z.string(),
  bandName: z.string(),
  unit: z.string(),
  dots: z.boolean().openapi({ description: 'HRV: a line over grey dots. Check-in: ink dots, nothing joining them.' }),
}).openapi('TrendWords')

const ReadinessLogRowShape: z.ZodType<ReadinessLogRow> = z.object({
  step: z.enum(['morning_hrv', 'check_in', 'sauna', 'cold', 'sleep']),
  label: z.string(),
  meta: z.string(),
}).openapi('ReadinessLogRow')

export const ReadinessViewBody: z.ZodType<ReadinessView> = z.object({
  date: z.string(),
  opensOn: z.enum(['read', 'morning_hrv', 'check_in']).openapi({ description: "The step the sheet opens on: today's typed reading when that is what is missing." }),
  reading: z.object({
    band: z.string(),
    from: z.string(),
    gauge: GaugeShape,
    labels: z.object({ value: z.string(), low: z.string(), high: z.string() }),
    lines: z.array(z.string()),
    source: z.string(),
    fellBack: z.string().nullable(),
  }).nullable(),
  missing: z.string().nullable().openapi({ description: 'Why there is no reading, when there is none.' }),
  notes: z.array(z.string()),
  trend: z.object({ data: TrendShape, words: TrendWordsShape }).nullable(),
  footnote: z.string().nullable(),
  log: z.array(ReadinessLogRowShape),
}).openapi('ReadinessView')

const Percent = z.number().min(0).max(100)

const MuscleDimensionShape: z.ZodType<MuscleDimension> = z.object({
  value: z.string(),
  unit: z.string(),
  pct: Percent.openapi({ description: 'The bar, out of 100.' }),
  note: z.string(),
}).openapi('MuscleDimension')

const MuscleWeekShape: z.ZodType<MuscleWeek> = z.object({
  label: z.string().openapi({ description: "'w1' is the oldest." }),
  value: z.string(),
  share: z.number().min(0).max(1).openapi({ description: 'The bar’s height as a share of the chart’s.' }),
  tone: z.enum(['none', 'under', 'met']).openapi({ description: 'Against the weekly target.' }),
}).openapi('MuscleWeek')

const QualityMixItemShape: z.ZodType<QualityMixItem> = z.object({
  key: z.enum(MUSCLE_QUALITIES),
  label: z.string(),
  value: z.string(),
  of: z.string().openapi({ description: "Printed after the value: '/20', '/4 sess'." }),
  pct: Percent,
  step: Step,
  none: z.boolean(),
}).openapi('QualityMixItem')

export const MuscleViewBody: z.ZodType<MuscleView> = z.object({
  date: z.string(),
  muscle: z.string(),
  verdict: z.object({
    standing: z.enum(['untrained', 'recovering', 'over', 'gap', 'close'])
      .openapi({ description: 'What the client draws; `untrained` and `gap` ask for work and read inverted.' }),
    text: z.string(),
    sub: z.string(),
  }),
  stimulus: MuscleDimensionShape,
  recovery: MuscleDimensionShape,
  weeks: z.object({ title: z.string(), target: z.string(), bars: z.array(MuscleWeekShape) }),
  fedBy: z.array(z.object({ exercise: z.string(), sets: z.string() })),
  fedByNone: z.string().openapi({ description: 'Said in the list’s place when it is empty.' }),
  mix: z.object({ title: z.string(), items: z.array(QualityMixItemShape) }),
}).openapi('MuscleView')

const QualitySessionRowShape: z.ZodType<QualitySessionRow> = z.object({
  kind: z.enum(['cardio', 'sport']),
  id: z.string().openapi({ description: 'The log entry the row opens.' }),
  name: z.string(),
  facts: z.string(),
  also: z.string().nullable().openapi({ description: 'The other qualities it credited.' }),
  day: z.string(),
}).openapi('QualitySessionRow')

export const QualityViewBody: z.ZodType<QualityView> = z.object({
  date: z.string(),
  quality: WholeBody,
  eyebrow: z.string(),
  title: z.string(),
  sub: z.string().nullable(),
  rows: z.array(QualitySessionRowShape),
  last: z.object({ label: z.string(), row: QualitySessionRowShape }).nullable()
    .openapi({ description: 'With an empty window: the newest session that ever credited it.' }),
}).openapi('QualityView')

const CardioSessionRowShape: z.ZodType<CardioSessionRow> = z.object({
  kind: z.enum(['cardio', 'sport']),
  id: z.string().openapi({ description: 'The log entry the row opens.' }),
  date: z.string(),
  day: z.string().openapi({ description: 'The date as printed.' }),
  name: z.string(),
  labels: z.array(z.string()).openapi({ description: 'Beside the name.' }),
  marks: z.array(z.string()).openapi({ description: 'On a line of their own, with the rating.' }),
  rating: z.number().int().min(1).max(5).nullable(),
  facts: z.string().nullable(),
  effect: z.string().nullable().openapi({ description: 'The tracker’s own word and its two effects.' }),
  people: z.array(z.string()),
  notes: z.string().nullable(),
}).openapi('CardioSessionRow')

export const CardioViewBody: z.ZodType<CardioView> = z.object({
  date: z.string(),
  sessions: z.array(CardioSessionRowShape).openapi({ description: 'Cardio and sport together, newest first.' }),
  names: z.object({ cardio: z.array(z.string()), sport: z.array(z.string()), all: z.array(z.string()) })
    .openapi({ description: 'The names a list can be narrowed to, for each lens.' }),
  typedHrNote: z.string().nullable()
    .openapi({ description: 'Said beside a typed average heart rate while nothing can read it. An intervals session’s is never read, so say nothing there.' }),
}).openapi('CardioView')

const CardioPointShape: z.ZodType<CardioPoint> = z.object({
  key: z.string(),
  label: z.string().openapi({ description: 'The axis label.' }),
  title: z.string().openapi({ description: 'The point’s own heading.' }),
  duration: z.number().nullable().openapi({ description: 'Minutes; null when not logged, 0 in an empty week or month.' }),
  second: z.number().nullable().openapi({ description: 'The second line’s value; null is a hole.' }),
  lone: z.boolean().openapi({ description: 'No neighbour to join on the second line: draw a dot.' }),
}).openapi('CardioPoint')

const CardioFrameShape: z.ZodType<CardioFrame> = z.object({
  frame: z.enum(TIME_FRAMES),
  grain: z.enum(['session', 'week', 'month']).openapi({ description: 'What a point is. Per session the lines bridge a hole; summed, a hole stays one.' }),
  points: z.array(CardioPointShape),
  hasSecond: z.boolean(),
  empty: z.string().nullable().openapi({ description: 'Said in the chart’s place.' }),
}).openapi('CardioFrame')

export const CardioProgressBody: z.ZodType<CardioProgressView> = z.object({
  date: z.string(),
  lens: z.enum(CARDIO_LENSES),
  filter: z.string(),
  filters: z.array(z.string()),
  second: z.object({ kind: z.enum(['pace', 'avgHr']), label: z.string() }),
  frames: z.array(CardioFrameShape),
  record: z.object({
    competitors: z.array(z.string()),
    results: z.array(z.object({
      competitor: z.string().nullable().openapi({ description: 'Null is against anyone.' }),
      frame: z.enum(TIME_FRAMES),
      win: z.number().int(), loss: z.number().int(), tie: z.number().int(),
    }).openapi('CardioResult')),
  }).nullable().openapi({ description: 'For one sport that tracks an opponent.' }),
}).openapi('CardioProgressView')

const StretchVolumeRowShape: z.ZodType<StretchVolumeRow> = z.object({
  muscle: z.string(),
  value: z.string(),
  pct: Percent.openapi({ description: 'The bar, out of 100.' }),
  met: z.boolean().openapi({ description: 'The week’s target is met.' }),
}).openapi('StretchVolumeRow')

const MobilitySessionRowShape: z.ZodType<MobilitySessionRow> = z.object({
  id: z.string().openapi({ description: 'The log entry the row opens.' }),
  date: z.string(),
  day: z.string().openapi({ description: 'The date as printed.' }),
  total: z.string(),
  stretches: z.array(z.object({
    name: z.string(), value: z.string(), notes: z.string().nullable(), muscles: z.string().nullable(),
  })),
}).openapi('MobilitySessionRow')

export const MobilityViewBody: z.ZodType<MobilityView> = z.object({
  date: z.string(),
  volume: z.object({ title: z.string(), target: z.string(), rows: z.array(StretchVolumeRowShape) })
    .openapi({ description: 'This week, furthest from the target first.' }),
  stretches: z.array(z.object({
    name: z.string(),
    muscles: z.array(z.string()).openapi({ description: 'The muscles it was last said to work.' }),
    points: z.array(z.object({ key: z.string(), label: z.string(), minutes: z.number() })),
  }).openapi('StretchLine')),
  sessions: z.array(MobilitySessionRowShape).openapi({ description: 'Newest first.' }),
}).openapi('MobilityView')

const ReadinessMethodRowShape: z.ZodType<ReadinessMethodRow> = z.object({
  method: z.enum(READINESS_METHODS),
  label: z.string(),
  needs: z.string(),
  chosen: z.boolean().openapi({ description: 'The verdict reads it now, picked or not.' }),
  tag: z.object({ text: z.string(), tone: z.enum(['ink', 'signal', 'plain']) }),
}).openapi('ReadinessMethodRow')

export const ProfileViewBody: z.ZodType<ProfileView> = z.object({
  date: z.string(),
  hrMax: z.object({
    status: z.string(),
    birthDate: z.string().nullable(),
    measured: z.number().nullable().openapi({ description: 'The number the person set.' }),
    proposal: z.object({ value: z.number(), text: z.string() }).nullable()
      .openapi({ description: 'The tracker’s peak while it is on offer; accepting it is a PATCH of the profile.' }),
  }),
  readiness: z.object({
    status: z.string(),
    picked: z.boolean().openapi({ description: 'False reads the best method there is data for.' }),
    methods: z.array(ReadinessMethodRowShape),
    connect: z.object({
      text: z.string(), sources: z.array(z.object({ name: z.string(), state: z.string() })), title: z.string(), how: z.string(),
    }).nullable(),
  }),
}).openapi('ProfileView')

export const WeekViewBody: z.ZodType<WeekView> = z.object({
  date: z.string(),
  start: z.string(),
  end: z.string(),
  outlook: z.array(z.object({ text: z.string(), strong: z.boolean() })).nullable().openapi({
    description: 'What the week’s plan would leave short, in runs to print end to end, the strong ones in bold; null with no lift left to do.',
  }),
}).openapi('WeekView')

const LiftRunShape: z.ZodType<LiftRun> = z.object({
  date: z.string(),
  day: z.string().openapi({ description: 'The date as printed.' }),
  group: z.string().nullable().openapi({ description: '"Superset" or "Circuit"; null for a lift on its own.' }),
  lifts: z.array(z.object({
    id: z.string().openapi({ description: 'The log entry the row opens.' }),
    exercise: z.string(),
    sets: z.array(z.string()).openapi({ description: 'Each set as printed.' }),
  })),
}).openapi('LiftRun')

export const WeightsViewBody: z.ZodType<WeightsView> = z.object({
  date: z.string(),
  log: z.array(LiftRunShape).openapi({ description: 'Newest first.' }),
  exercises: z.array(z.string()).openapi({ description: 'Every lift ever logged, by name.' }),
  oneRepMax: z.object({
    upToReps: z.number().int().openapi({ description: 'Offer a one-rep max for a set with a load and no more reps than this.' }),
    notToFailure: z.string().openapi({ description: 'Said when the set was not taken to failure.' }),
  }),
}).openapi('WeightsView')

const LiftNameShape: z.ZodType<LiftName> = z.object({
  name: z.string(),
  spellings: z.array(z.string()).openapi({
    description: 'Other spellings of it, matched as the name is: letters and digits only, whatever the case. A name wins over a spelling.',
  }),
  timed: z.boolean().openapi({ description: 'A hold, logged in seconds.' }),
  from: z.enum(['log', 'catalogue', 'file', 'spelling', 'named']).openapi({
    description: 'Logged before; in the catalogue; on file with its muscles; known only by a spelling; or only planned, or only known to be a hold. A picker does not offer the last two, and the last is still asked its movement.',
  }),
}).openapi('LiftName')

const MovementAreaShape: z.ZodType<MovementArea> = z.object({
  label: z.string(),
  choices: z.array(z.object({
    pattern: Pattern,
    label: z.string(),
    like: z.string().openapi({ description: 'Common lifts of the same movement.' }),
    muscles: z.array(z.string()).openapi({ description: 'The muscles it is linked to.' }),
  })),
}).openapi('MovementArea')

export const LiftsViewBody: z.ZodType<LiftsView> = z.object({
  date: z.string(),
  lifts: z.array(LiftNameShape).openapi({ description: 'In the order a picker offers them.' }),
  movements: z.array(MovementAreaShape).openapi({ description: 'Asked of a name no lift matches; the answer is the log route’s `pattern`.' }),
}).openapi('LiftsView')

const MuscleLiftShape: z.ZodType<MuscleLift> = z.object({
  name: z.string(),
  line: z.string().openapi({ description: 'When it was last logged and what was done, or that it never was.' }),
  today: z.boolean().openapi({ description: 'Logged today already.' }),
  timed: z.boolean(),
  sets: z.array(LiftSetBody).openapi({ description: 'What was last done, to start from; empty when never logged.' }),
}).openapi('MuscleLift')

export const MuscleLiftsViewBody: z.ZodType<MuscleLiftsView> = z.object({
  date: z.string(),
  muscle: z.string(),
  lifts: z.array(MuscleLiftShape).openapi({ description: 'The ones logged, latest first, then the ones never logged, prime movers first.' }),
}).openapi('MuscleLiftsView')

const LiftFillShape: z.ZodType<LiftFill> = z.object({
  from: z.enum(FILL_FROM),
  label: z.string(),
  id: z.string().openapi({ description: 'The log entry; two ways to fill may be the same session.' }),
  day: z.string().openapi({ description: 'Its day inside a sentence.' }),
  sets: z.array(LiftSetBody),
  line: z.string().openapi({ description: 'The sets as printed.' }),
}).openapi('LiftFill')

export const LiftViewBody: z.ZodType<LiftView> = z.object({
  date: z.string(),
  exercise: z.string(),
  fills: z.array(LiftFillShape).openapi({ description: 'The past sessions its sets can be filled from, the last one first; empty when never logged.' }),
  bests: z.array(LiftSetBody).openapi({
    description: 'A new set with a load is a personal best when none of these has both its load or more and its reps or more. A hold is held against holds only, by its seconds, at any load.',
  }),
  progress: z.object({
    timed: z.boolean().openapi({ description: 'Draw `longest`, in seconds, rather than the load.' }),
    points: z.array(z.object({
      key: z.string(), label: z.string(),
      maxWeight: z.number(),
      volume: z.number().openapi({ description: 'Load times reps, in kg.' }),
      longest: z.number(),
    })).openapi({ description: 'One a session, oldest first.' }),
  }),
}).openapi('LiftView')

const OneRepMaxShape: z.ZodType<OneRepMaxView> = z.object({
  label: z.string(), value: z.string(), note: z.string(),
}).openapi('OneRepMax')

export const OneRepMaxBody: z.ZodType<{ oneRepMax: OneRepMaxView | null }> = z.object({
  oneRepMax: OneRepMaxShape.nullable().openapi({ description: 'Null when no set supports one.' }),
})

export const FinishViewBody: z.ZodType<FinishView> = z.object({
  date: z.string(),
  change: z.object({
    maps: z.array(z.object({ label: z.string(), zones: z.array(ZoneFillShape) })).openapi({ description: 'Before, then after.' }),
    trained: z.array(z.string()).openapi({ description: 'The muscles the lifts reached, to be edged on both maps.' }),
    caption: z.string(),
    rows: z.array(z.object({ muscle: z.string(), before: z.string(), after: z.string() })).openapi({ description: 'Most moved first.' }),
    mix: z.array(z.object({ label: z.string(), mostly: z.string(), count: z.string() }))
      .openapi({ description: 'The quality most of the sets trained: these lifts, then the window.' }),
  }).nullable().openapi({ description: 'Null when the lifts count for no muscle.' }),
}).openapi('FinishView')
