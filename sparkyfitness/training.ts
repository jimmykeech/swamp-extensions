import { z } from "npm:zod@4.1.12";

const uuid = z.guid();
const date = z.iso.date();
const time = z.iso.time({ precision: -1 });
const timestamp = z.iso.datetime();
const positiveInt = z.number().int().positive();
const nonnegative = z.number().nonnegative();
const nonnegativeInt = nonnegative.int();
const numericId = z.union([positiveInt, z.string().regex(/^[1-9]\d*$/)]);
const name = z.string().trim().min(1);
const text = z.string().nullish();
const metric = z.number().nullish();
const noArgs = z.object({});
const uuidArgs = z.object({ id: uuid });
const numericIdArgs = z.object({ id: numericId });
const pagination = {
  page: positiveInt.optional(),
  limit: positiveInt.optional(),
};

function snakeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeValue);
  if (value !== null && typeof value === "object") {
    return snakeBody(value as Record<string, unknown>);
  }
  return value;
}

function snakeBody(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key.replace(/[A-Z]/g, (letter) => "_" + letter.toLowerCase()),
      key === "detailData" ? value : snakeValue(value),
    ]),
  );
}

function exerciseBody(args: Record<string, unknown>): Record<string, unknown> {
  return { exerciseData: JSON.stringify(snakeBody(args)) };
}

function exerciseListQuery(
  { equipmentFilter, muscleGroupFilter, ...args }: Record<string, unknown>,
): Record<string, unknown> {
  return {
    ...args,
    equipmentFilter: (equipmentFilter as string[] | undefined)?.join(","),
    muscleGroupFilter: (muscleGroupFilter as string[] | undefined)?.join(","),
  };
}

function literalQuery(args: Record<string, unknown>): Record<string, unknown> {
  return args;
}

const exerciseFields = z.object({
  name,
  category: z.string().optional(),
  description: z.string().optional(),
  caloriesPerHour: nonnegative.optional(),
  isCustom: z.boolean().optional(),
  sharedWithPublic: z.boolean().optional(),
  isQuickExercise: z.boolean().optional(),
  force: z.string().optional(),
  level: z.string().optional(),
  mechanic: z.string().optional(),
  equipment: z.array(z.string()).optional(),
  primaryMuscles: z.array(z.string()).optional(),
  secondaryMuscles: z.array(z.string()).optional(),
  instructions: z.array(z.string()).optional(),
  images: z.array(z.string()).optional(),
  modality: z.string().optional(),
  sourceId: z.string().optional(),
  healthActivityType: text,
  loadConvention: z.string().optional(),
  bodyweightPercentage: z.number().positive().max(200).optional(),
});

const planSet = z.object({
  id: numericId.nullish(),
  setNumber: positiveInt,
  setType: text,
  reps: metric,
  weight: metric,
  duration: z.number().int().nullish(),
  restTime: metric,
  notes: text,
});

const presetSet = planSet.omit({ id: true }).extend({ distance: metric });

const entrySet = presetSet.extend({
  id: numericId.nullish(),
  rpe: metric,
  rir: z.number().min(0).max(10).nullish(),
  side: z.enum(["left", "right"]).nullish(),
  startedAt: timestamp.nullish(),
  completedAt: timestamp.nullish(),
  isPr: z.boolean().optional(),
});

const activityDetails = z.array(z.object({
  id: z.string().optional(),
  providerName: z.string().optional(),
  detailType: z.string().optional(),
  detailData: z.json().optional(),
})).max(100).optional();

const progression = {
  progressionMode: z.enum([
    "rep_goal",
    "fixed",
    "step_load",
    "manual",
    "double_progression",
  ]).nullish(),
  repGoal: positiveInt.nullish(),
  incrementType: z.enum(["weight", "reps"]).nullish(),
  incrementValue: z.number().positive().nullish(),
  equipmentBrand: text,
};

const presetFields = z.object({
  name,
  description: text,
  isPublic: z.boolean().optional(),
  workoutFormat: z.enum([
    "standard",
    "interval",
    "tabata",
    "amrap",
    "emom",
    "for_time",
  ]).optional(),
  timeCapSeconds: positiveInt.max(86400).nullish(),
  exercises: z.array(z.object({
    exerciseId: name,
    imageUrl: text,
    sortOrder: nonnegativeInt.optional(),
    supersetGroup: z.number().int().nullish(),
    ...progression,
    rampIncrement: z.number().min(-9999.99).max(9999.99).nullish(),
    failuresAllowed: nonnegativeInt.max(5).nullish(),
    deloadPercent: z.number().min(1).max(50).nullish(),
    amrapBonusReps: positiveInt.max(100).nullish(),
    amrapBonusMultiplier: z.number().gt(1).max(5).nullish(),
    repRangeMin: positiveInt.max(100).nullish(),
    repStep: positiveInt.max(10).nullish(),
    machineId: uuid.nullish(),
    sets: z.array(presetSet).max(200).optional(),
  })).max(100).optional(),
});

const sessionExercises = z.array(z.object({
  id: uuid.optional(),
  exerciseId: uuid.nullable(),
  sortOrder: nonnegativeInt.optional(),
  durationMinutes: nonnegative.optional(),
  caloriesBurned: nonnegative.optional(),
  notes: text,
  supersetGroup: z.number().int().nullish(),
  ...progression,
  sets: z.array(entrySet).max(200).optional(),
  entryTime: time.nullish(),
  workoutPlanAssignmentId: numericId.nullish(),
})).min(1).max(100).optional();

const sessionFields = {
  entryDate: date,
  description: text,
  notes: text,
  location: z.string().trim().max(255).nullish(),
  exercises: sessionExercises,
  finishedAt: timestamp.nullish(),
  activityDetails,
};

function createSessionBody(
  { workoutPlanAssignmentId, ...args }: Record<string, unknown>,
): Record<string, unknown> {
  return { ...snakeBody(args), workoutPlanAssignmentId };
}

const planFields = z.object({
  planName: name,
  description: text,
  startDate: date.nullish(),
  endDate: date.nullish(),
  isActive: z.boolean().nullish(),
  scheduleType: z.enum(["weekly", "sequential"]).optional(),
  entryMode: z.enum(["prompt", "prefill"]).optional(),
  currentClientDate: date.nullish(),
  assignments: z.array(z.object({
    id: numericId.nullish(),
    dayOfWeek: nonnegativeInt.max(6).nullish(),
    sessionIndex: nonnegativeInt.nullish(),
    sessionName: text,
    workoutPresetId: numericId.nullish(),
    exerciseId: uuid.nullish(),
    sortOrder: nonnegativeInt.nullish(),
    sets: z.array(planSet).max(200).nullish(),
  })).max(500).nullish(),
});

function planBody(
  { currentClientDate, ...args }: Record<string, unknown>,
): Record<string, unknown> {
  return { ...snakeBody(args), currentClientDate };
}

export const training = {
  listExercises: [
    "GET",
    "/api/exercises",
    z.object({
      searchTerm: z.string().optional(),
      categoryFilter: z.string().optional(),
      ownershipFilter: z.enum(["all", "mine", "family", "public", "system"])
        .optional(),
      equipmentFilter: z.array(z.string()).optional(),
      muscleGroupFilter: z.array(z.string()).optional(),
      currentPage: positiveInt.optional(),
      itemsPerPage: positiveInt.optional(),
    }),
    exerciseListQuery,
  ],
  getExercise: ["GET", "/api/exercises/:id", uuidArgs],
  createExercise: ["POST", "/api/exercises", exerciseFields, exerciseBody],
  updateExercise: [
    "PUT",
    "/api/exercises/:id",
    exerciseFields.partial().extend(uuidArgs.shape),
    exerciseBody,
  ],
  deleteExercise: [
    "DELETE",
    "/api/exercises/:id",
    uuidArgs.extend({
      mode: z.enum(["hide", "delete", "delete_with_history"]).optional(),
      clientDate: date.optional(),
    }),
    literalQuery,
  ],

  getExerciseEntry: ["GET", "/api/exercise-entries/:id", uuidArgs],
  updateExerciseEntry: [
    "PUT",
    "/api/exercise-entries/:id",
    uuidArgs.extend({
      exerciseId: uuid.nullish(),
      exerciseName: name.optional(),
      entryDate: date.optional(),
      entryTime: time.nullish(),
      recordTimezone: z.string().min(1).max(64).nullish(),
      durationMinutes: nonnegative.optional(),
      caloriesBurned: nonnegative.optional(),
      caloriesApplied: nonnegative.nullish(),
      notes: text,
      workoutPlanAssignmentId: numericId.optional(),
      steps: nonnegativeInt.optional(),
      distance: nonnegative.nullish(),
      avgHeartRate: metric,
      maxHeartRate: metric,
      sortOrder: nonnegativeInt.optional(),
      supersetGroup: z.number().int().nullish(),
      imageUrl: z.null().optional(),
      workoutEffort: positiveInt.max(10).nullish(),
      sets: z.array(entrySet).max(200).optional(),
      activityDetails,
    }),
    snakeBody,
  ],

  listWorkoutPresets: ["GET", "/api/workout-presets", z.object(pagination)],
  getWorkoutPreset: ["GET", "/api/workout-presets/:id", numericIdArgs],
  createWorkoutPreset: [
    "POST",
    "/api/workout-presets",
    presetFields,
    snakeBody,
  ],
  updateWorkoutPreset: [
    "PUT",
    "/api/workout-presets/:id",
    presetFields.partial().extend(numericIdArgs.shape),
    snakeBody,
  ],
  deleteWorkoutPreset: ["DELETE", "/api/workout-presets/:id", numericIdArgs],

  // The diary endpoint returns both grouped sessions and standalone entries.
  listWorkoutSessions: [
    "GET",
    "/api/exercise-entries/by-date",
    z.object({
      selectedDate: date,
      userId: uuid.optional(),
    }),
    literalQuery,
  ],
  getWorkoutSession: ["GET", "/api/exercise-preset-entries/:id", uuidArgs],
  createWorkoutSession: [
    "POST",
    "/api/exercise-preset-entries",
    z.object({
      ...sessionFields,
      id: uuid.optional(),
      name: text,
      workoutPresetId: positiveInt.nullish(),
      workoutPlanAssignmentId: numericId.nullish(),
      source: z.string().optional(),
    }).refine(
      (args) =>
        args.workoutPresetId != null ||
        (!!args.name?.trim() && !!args.exercises),
      "Freeform sessions require a name and at least one exercise",
    ),
    createSessionBody,
  ],
  updateWorkoutSession: [
    "PUT",
    "/api/exercise-preset-entries/:id",
    uuidArgs.extend({
      ...sessionFields,
      entryDate: date.optional(),
      name: name.optional(),
      revision: positiveInt.optional(),
    }),
    snakeBody,
  ],
  deleteWorkoutSession: [
    "DELETE",
    "/api/exercise-preset-entries/:id",
    uuidArgs,
  ],

  listWorkoutPlans: ["GET", "/api/workout-plan-templates", noArgs],
  getWorkoutPlan: ["GET", "/api/workout-plan-templates/:id", numericIdArgs],
  createWorkoutPlan: [
    "POST",
    "/api/workout-plan-templates",
    planFields,
    planBody,
  ],
  updateWorkoutPlan: [
    "PUT",
    "/api/workout-plan-templates/:id",
    planFields.partial().extend(numericIdArgs.shape),
    planBody,
  ],
  deleteWorkoutPlan: [
    "DELETE",
    "/api/workout-plan-templates/:id",
    numericIdArgs,
  ],
} as const;
