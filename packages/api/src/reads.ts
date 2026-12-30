// The three reads' routes (RFC 0094 step 2c). Every read takes `date`, the
// person's own calendar day: the server's clock sits in some other time zone
// and cannot know it, so the client always says.
import { createRoute, z } from '@hono/zod-openapi'
import { CARDIO_LENSES, MUSCLE_QUALITIES } from '@tekio/core'
import { DateQuery, ErrorBody, json, failures } from './schemas'
import {
  HomeBody, AdaptationsBody, ReadinessBody, HomeViewBody, AdaptationsViewBody, ReadinessViewBody,
  MuscleViewBody, QualityViewBody, WholeBody, CardioViewBody, CardioProgressBody,
  MobilityViewBody, ProfileViewBody, WeekViewBody, WeightsViewBody, LiftsViewBody, LiftViewBody, MuscleLiftsViewBody,
  OneRepMaxBody, FinishViewBody,
} from './readShapes'
import { LiftSetBody } from './weights'

export const homeRoute = createRoute({
  method: 'get', path: '/read/home', security: [{ bearer: [] }],
  summary: 'Home: what is missing, and whether today can push.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Home read.', HomeBody), ...failures },
})

export const adaptationsRoute = createRoute({
  method: 'get', path: '/read/adaptations', security: [{ bearer: [] }],
  summary: 'Adaptations: one muscle-linked quality, explained.',
  request: {
    query: z.object({
      date: DateQuery,
      quality: z.enum(MUSCLE_QUALITIES).openapi({ description: 'The muscle-linked quality to map.' }),
    }),
  },
  responses: { 200: json('The Adaptations read.', AdaptationsBody), ...failures },
})

export const readinessRoute = createRoute({
  method: 'get', path: '/read/readiness', security: [{ bearer: [] }],
  summary: "Readiness: today's reading and the days behind it.",
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The readiness read.', ReadinessBody), ...failures },
})

// What Home prints of its read (RFCs 0096, 0118), so the phone apps draw the web's
// own sentences. `lastNight` is the person's own, as `date` is: "last night"
// turns over at 04:00 on their clock, not the server's.
export const homeViewRoute = createRoute({
  method: 'get', path: '/view/home', security: [{ bearer: [] }], operationId: 'getHomeView',
  summary: 'Home as it is printed: the verdict, the readiness card, the map’s callouts and the tiles.',
  request: {
    query: z.object({
      date: DateQuery,
      lastNight: DateQuery.openapi({ description: 'The wake date the person’s clock calls last night: `date`, or the day before until 04:00.' }),
    }),
  },
  responses: { 200: json('The Home view.', HomeViewBody), ...failures },
})

export const adaptationsViewRoute = createRoute({
  method: 'get', path: '/view/adaptations', security: [{ bearer: [] }], operationId: 'getAdaptationsView',
  summary: 'Adaptations as it is printed: the header, a body map for each muscle-linked quality, and the effort spectrum.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Adaptations view.', AdaptationsViewBody), ...failures },
})

export const readinessViewRoute = createRoute({
  method: 'get', path: '/view/readiness', security: [{ bearer: [] }], operationId: 'getReadinessView',
  summary: 'The readiness sheet as it is printed: the reading on the person’s normal, the chart and what can be logged.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The readiness view.', ReadinessViewBody), ...failures },
})

export const muscleViewRoute = createRoute({
  method: 'get', path: '/view/muscle', security: [{ bearer: [] }], operationId: 'getMuscleView',
  summary: 'One muscle’s sheet as it is printed: the verdict, stimulus and recovery, six weeks, what fed it and its quality mix.',
  request: {
    query: z.object({
      date: DateQuery,
      muscle: z.string().min(1).openapi({ description: 'The muscle’s name, as the Home view’s map names it.', example: 'Chest' }),
    }),
  },
  responses: { 200: json('The muscle view.', MuscleViewBody), ...failures, 404: json('No such muscle.', ErrorBody) },
})

export const qualityViewRoute = createRoute({
  method: 'get', path: '/view/quality', security: [{ bearer: [] }], operationId: 'getQualityView',
  summary: 'One whole-body quality’s sheet as it is printed: the sessions that credited it.',
  request: { query: z.object({ date: DateQuery, quality: WholeBody }) },
  responses: { 200: json('The quality view.', QualityViewBody), ...failures },
})

export const cardioViewRoute = createRoute({
  method: 'get', path: '/view/cardio', security: [{ bearer: [] }], operationId: 'getCardioView',
  summary: 'Cardio’s history as it is printed: every cardio and sport session, newest first.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Cardio view.', CardioViewBody), ...failures },
})

export const cardioProgressRoute = createRoute({
  method: 'get', path: '/view/cardio/progress', security: [{ bearer: [] }], operationId: 'getCardioProgress',
  summary: 'Cardio’s chart as it is drawn, in every time frame, and one sport’s record against its opponents.',
  request: {
    query: z.object({
      date: DateQuery,
      lens: z.enum(CARDIO_LENSES),
      filter: z.string().min(1).default('All').openapi({ description: 'One of the view’s own `filters`.' }),
    }),
  },
  responses: { 200: json('The chart.', CardioProgressBody), ...failures },
})

export const mobilityViewRoute = createRoute({
  method: 'get', path: '/view/mobility', security: [{ bearer: [] }], operationId: 'getMobilityView',
  summary: 'Mobility as it is printed: this week’s minutes per muscle, each stretch over time and the history.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Mobility view.', MobilityViewBody), ...failures },
})

export const profileViewRoute = createRoute({
  method: 'get', path: '/view/profile', security: [{ bearer: [] }], operationId: 'getProfileView',
  summary: 'Profile as it is printed: the max heart rate and how readiness is measured.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Profile view.', ProfileViewBody), ...failures },
})

export const weekViewRoute = createRoute({
  method: 'get', path: '/view/week', security: [{ bearer: [] }], operationId: 'getWeekView',
  summary: 'What a week’s planned lifts would leave short, over the days still to come.',
  request: {
    query: z.object({ date: DateQuery, start: DateQuery.openapi({ description: 'The first day of the week shown.', example: '2026-10-19' }) }),
  },
  responses: { 200: json('The week’s view.', WeekViewBody), ...failures },
})

export const weightsViewRoute = createRoute({
  method: 'get', path: '/view/weights', security: [{ bearer: [] }], operationId: 'getWeightsView',
  summary: 'The Weights log as it is printed, newest first, a superset as one row.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The Weights view.', WeightsViewBody), ...failures },
})

export const liftsViewRoute = createRoute({
  method: 'get', path: '/view/lifts', security: [{ bearer: [] }], operationId: 'getLiftsView',
  summary: 'Every lift a picker offers, with its other spellings, and the question for a name nothing knows.',
  request: { query: z.object({ date: DateQuery }) },
  responses: { 200: json('The lifts.', LiftsViewBody), ...failures },
})

export const liftViewRoute = createRoute({
  method: 'get', path: '/view/lift', security: [{ bearer: [] }], operationId: 'getLiftView',
  summary: 'One lift for its log form: the sessions its sets can be filled from, the sets to beat, and its progress.',
  request: {
    query: z.object({
      date: DateQuery,
      exercise: z.string().trim().min(1).openapi({ description: 'The lift’s name on file, whatever the case.', example: 'Bench Press' }),
      entry: z.string().min(1).optional().openapi({ description: 'The log entry being written now: neither its own last time nor its own best.' }),
    }),
  },
  responses: { 200: json('The lift.', LiftViewBody), ...failures },
})

export const muscleLiftsViewRoute = createRoute({
  method: 'get', path: '/view/muscle/lifts', security: [{ bearer: [] }], operationId: 'getMuscleLiftsView',
  summary: 'The lifts that feed one muscle, with what was last done of each.',
  request: {
    query: z.object({
      date: DateQuery,
      muscle: z.string().min(1).openapi({ description: 'The muscle’s name, as the Home view’s map names it.', example: 'Chest' }),
    }),
  },
  responses: { 200: json('The muscle’s lifts.', MuscleLiftsViewBody), ...failures },
})

// The two asked about sets still on a form, so they carry them in a body; they
// write nothing.
export const oneRepMaxRoute = createRoute({
  method: 'post', path: '/view/one-rep-max', security: [{ bearer: [] }], operationId: 'askOneRepMax',
  summary: 'The best one-rep max these sets support, taken to failure.',
  request: {
    body: { required: true, content: { 'application/json': { schema: z.object({ sets: z.array(LiftSetBody) }) } } },
  },
  responses: { 200: json('The answer.', OneRepMaxBody), ...failures },
})

export const finishViewRoute = createRoute({
  method: 'post', path: '/view/finish', security: [{ bearer: [] }], operationId: 'askFinishView',
  summary: 'What finishing these lifts does to the body map: before and after, and the quality they mostly trained.',
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            date: DateQuery,
            lifts: z.array(z.object({
              id: z.string().min(1).optional().openapi({ description: 'Its log entry, once a set of it is in: the sets given stand in for the entry’s.' }),
              date: DateQuery,
              exercise: z.string().trim().min(1),
              sets: z.array(LiftSetBody),
            })).min(1).openapi({ description: 'One lift, or the lifts of a superset.' }),
          }),
        },
      },
    },
  },
  responses: { 200: json('The finish view.', FinishViewBody), ...failures },
})
