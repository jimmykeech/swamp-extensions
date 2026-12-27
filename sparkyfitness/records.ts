/**
 * Map SparkyFitness v1.14.1 JSON into swamp resource records.
 *
 * The server returns snake_case rows whose numeric columns are sometimes
 * strings. These helpers keep the fields a diary query needs and drop the
 * profile, goal, and calorie-input objects that the daily summary also carries.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const uuid = z.uuid();

/** Arguments for logging one food diary row. */
export const LogFoodArgs = z.object({
  foodId: uuid,
  entryDate: date,
  mealType: z.string().trim().min(1).max(64),
  quantity: z.number().positive().max(100_000),
  unit: z.string().trim().min(1).max(32),
  variantId: uuid,
  notes: z.string().max(2_000).default(""),
  entryTime: clock.optional(),
  clientId: uuid.optional(),
});

/** Arguments for logging one exercise diary row. */
export const LogExerciseArgs = z.object({
  exerciseId: uuid,
  entryDate: date,
  exerciseName: z.string().trim().min(1).max(160).optional(),
  durationMinutes: z.number().nonnegative().max(1_440).optional(),
  caloriesBurned: z.number().nonnegative().max(20_000).optional(),
  distance: z.number().nonnegative().max(1_000_000).optional(),
  reps: z.number().int().nonnegative().max(100_000).optional(),
  weight: z.number().nonnegative().max(100_000).optional(),
  sets: z.array(z.object({
    reps: z.number().nonnegative().max(100_000).optional(),
    weight: z.number().nonnegative().max(100_000).optional(),
    duration: z.number().int().nonnegative().max(86_400).optional(),
  })).max(100).optional(),
  notes: z.string().max(2_000).default(""),
  entryTime: clock.optional(),
  clientId: uuid.optional(),
}).check((ctx) => {
  const value = ctx.value;
  if (
    value.durationMinutes === undefined && value.sets === undefined &&
    value.reps === undefined && value.distance === undefined
  ) {
    ctx.issues.push({
      code: "custom",
      message: "Provide durationMinutes, sets, reps, or distance",
      input: value,
    });
  }
});

/** Arguments for logging a one-off water amount in millilitres. */
export const LogWaterArgs = z.object({
  entryDate: date,
  waterMl: z.number().positive().max(20_000),
  clientId: uuid.optional(),
});

/** Arguments for one check-in measurement upsert. */
export const LogCheckInArgs = z.object({
  entryDate: date,
  weight: z.number().positive().max(500).nullish(),
  neck: z.number().positive().max(200).nullish(),
  waist: z.number().positive().max(300).nullish(),
  hips: z.number().positive().max(300).nullish(),
  steps: z.number().int().nonnegative().max(200_000).nullish(),
  height: z.number().positive().max(300).nullish(),
  bodyFatPercentage: z.number().positive().max(80).nullish(),
  muscleMassKg: z.number().min(0).max(999.99).nullish(),
  boneMassKg: z.number().min(0).max(999.99).nullish(),
  bodyWaterPercentage: z.number().min(0).max(100).nullish(),
  bmr: z.number().min(600).max(6_000).nullish(),
  restingHeartRate: z.number().int().min(25).max(250).nullish(),
}).check((ctx) => {
  const { entryDate: _, ...measurements } = ctx.value;
  if (Object.values(measurements).every((item) => item === undefined)) {
    ctx.issues.push({
      code: "custom",
      message: "Provide at least one measurement",
      input: ctx.value,
    });
  }
});

/** Date used by every diary read. */
export const DiaryArgs = z.object({ date });

/** Library search shared by foods and exercises. */
export const SearchArgs = z.object({
  query: z.string().trim().min(1).max(120),
  limit: z.number().int().positive().max(25).default(20),
});

/** Id of a diary row to remove. */
export const EntryIdArgs = z.object({ id: uuid });

/** One logged food row, keyed by the SparkyFitness entry id. */
export const FoodEntry = z.object({
  id: z.string().min(1).max(80),
  entryDate: z.string().max(10),
  mealType: z.string().max(64),
  foodId: z.string().max(80),
  variantId: z.string().max(80),
  foodName: z.string().max(200),
  quantity: z.number().nullable(),
  unit: z.string().max(32),
  calories: z.number().nullable(),
  notes: z.string().max(2_000),
  entryTime: z.string().max(5),
  clientId: z.string().max(80),
});

/** One set inside an exercise entry. `durationSeconds` is the API's set duration. */
export const ExerciseSet = z.object({
  reps: z.number().nullable(),
  weight: z.number().nullable(),
  durationSeconds: z.number().nullable(),
});

/** One logged exercise row, keyed by the SparkyFitness entry id. */
export const ExerciseEntry = z.object({
  id: z.string().min(1).max(80),
  entryDate: z.string().max(10),
  exerciseId: z.string().max(80),
  exerciseName: z.string().max(200),
  durationMinutes: z.number().nullable(),
  caloriesBurned: z.number().nullable(),
  distance: z.number().nullable(),
  reps: z.number().nullable(),
  weight: z.number().nullable(),
  sets: z.array(ExerciseSet).max(100),
  notes: z.string().max(2_000),
  entryTime: z.string().max(5),
});

/** Daily water total in millilitres. */
export const WaterIntake = z.object({
  entryDate: z.string().max(10),
  waterMl: z.number().nonnegative(),
});

/** Check-in measurements for one date. `found` is false when that date has none. */
export const CheckIn = z.object({
  id: z.string().max(80),
  entryDate: z.string().max(10),
  found: z.boolean(),
  weight: z.number().nullable(),
  neck: z.number().nullable(),
  waist: z.number().nullable(),
  hips: z.number().nullable(),
  steps: z.number().nullable(),
  height: z.number().nullable(),
  bodyFatPercentage: z.number().nullable(),
  muscleMassKg: z.number().nullable().default(null),
  boneMassKg: z.number().nullable().default(null),
  bodyWaterPercentage: z.number().nullable().default(null),
  bmr: z.number().nullable().default(null),
  restingHeartRate: z.number().nullable().default(null),
});

/** Counts for one diary date. Individual rows are separate resources. */
export const Diary = z.object({
  date: z.string().max(10),
  fetchedAt: z.string().max(40),
  foodCount: z.number().int().nonnegative(),
  exerciseCount: z.number().int().nonnegative(),
  foodCalories: z.number().nonnegative(),
  exerciseCalories: z.number().nonnegative(),
  waterMl: z.number().nonnegative(),
  checkInFound: z.boolean(),
});

/** One food from the user's library. */
export const FoodCatalogItem = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(200),
  brand: z.string().max(200),
  variantId: z.string().max(80).default(""),
  calories: z.number().nullable(),
  servingSize: z.number().nullable(),
  servingUnit: z.string().max(32),
});

/** One exercise from the user's library. */
export const ExerciseCatalogItem = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(200),
  equipment: z.string().max(120),
  muscleGroup: z.string().max(120),
  category: z.string().max(80),
});

/** The latest search, plus the ids written as catalog resources. */
export const SearchReceipt = z.object({
  kind: z.enum(["food", "exercise"]),
  query: z.string().max(120),
  fetchedAt: z.string().max(40),
  count: z.number().int().nonnegative(),
  returned: z.number().int().nonnegative(),
  truncated: z.boolean(),
  ids: z.array(z.string().max(80)).max(25),
});

/** Logged food arguments. */
export type LogFood = z.infer<typeof LogFoodArgs>;
/** Logged exercise arguments. */
export type LogExercise = z.infer<typeof LogExerciseArgs>;
/** Logged water arguments. */
export type LogWater = z.infer<typeof LogWaterArgs>;
/** Logged check-in arguments. */
export type LogCheckIn = z.infer<typeof LogCheckInArgs>;
/** Stored food entry. */
export type FoodEntryRecord = z.infer<typeof FoodEntry>;
/** Stored exercise entry. */
export type ExerciseEntryRecord = z.infer<typeof ExerciseEntry>;
/** Stored water total. */
export type WaterIntakeRecord = z.infer<typeof WaterIntake>;
/** Stored check-in. */
export type CheckInRecord = z.infer<typeof CheckIn>;
/** Stored diary counts. */
export type DiaryRecord = z.infer<typeof Diary>;
/** Stored food library row. */
export type FoodCatalogRecord = z.infer<typeof FoodCatalogItem>;
/** Stored exercise library row. */
export type ExerciseCatalogRecord = z.infer<typeof ExerciseCatalogItem>;
/** Stored search receipt. */
export type SearchReceiptRecord = z.infer<typeof SearchReceipt>;

/** Swamp data name for a remote id. The prefix keeps specs from sharing a path. */
export function resourceName(prefix: string, id: string): string {
  const clean = id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[._]+/, "").slice(
    0,
    80,
  );
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(clean)) {
    throw new Error(`SparkyFitness id cannot be stored: ${prefix}`);
  }
  return `${prefix}-${clean}`;
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, max);
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function pickText(
  row: Record<string, unknown>,
  keys: string[],
  max: number,
): string {
  for (const key of keys) {
    const value = text(row[key], max);
    if (value) return value;
  }
  return "";
}

function pickNumber(
  row: Record<string, unknown>,
  keys: string[],
): number | null {
  for (const key of keys) {
    const value = numberOrNull(row[key]);
    if (value !== null) return value;
  }
  return null;
}

function rowsFrom(value: unknown, keys: string[]): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap((item) => rowsFrom(item, keys));
  }
  const row = record(value);
  if (!row) return [];
  for (const key of keys) {
    if (Array.isArray(row[key])) return rowsFrom(row[key], keys);
  }
  return [row];
}

function setsFrom(value: unknown): z.infer<typeof ExerciseSet>[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((item) => {
    const row = record(item);
    if (!row) return [];
    return [{
      reps: numberOrNull(row.reps),
      weight: numberOrNull(row.weight),
      durationSeconds: numberOrNull(
        row.duration ?? row.duration_seconds ?? row.durationSeconds,
      ),
    }];
  });
}

function variantOf(
  row: Record<string, unknown>,
): Record<string, unknown> | null {
  const direct = record(row.variant) ?? record(row.default_variant) ??
    record(row.defaultVariant);
  if (direct) return direct;
  if (Array.isArray(row.variants)) {
    return record(
      row.variants.find((variant) => record(variant)?.is_default === true),
    ) ?? record(row.variants[0]);
  }
  return null;
}

/** JSON body for `POST /api/food-entries`. */
export function foodEntryBody(
  args: LogFood,
  clientId: string,
): Record<string, unknown> {
  return {
    food_id: args.foodId,
    variant_id: args.variantId,
    meal_type: args.mealType,
    quantity: args.quantity,
    unit: args.unit,
    entry_date: args.entryDate,
    entry_time: args.entryTime,
    notes: args.notes,
    client_id: clientId,
  };
}

/** JSON body for `POST /api/exercise-entries`. */
export function exerciseEntryBody(args: LogExercise): Record<string, unknown> {
  return {
    id: args.clientId,
    exercise_id: args.exerciseId,
    exercise_name: args.exerciseName,
    entry_date: args.entryDate,
    entry_time: args.entryTime,
    duration_minutes: args.durationMinutes,
    calories_burned: args.caloriesBurned,
    distance: args.distance,
    reps: args.reps,
    weight: args.weight,
    sets: args.sets,
    notes: args.notes,
  };
}

/** JSON body for `POST /api/v2/measurements/water-intake/custom`. */
export function waterBody(
  args: LogWater,
  clientId: string,
): Record<string, unknown> {
  return {
    entry_date: args.entryDate,
    water_ml: args.waterMl,
    client_id: clientId,
  };
}

/** JSON body for `POST /api/measurements/check-in`. */
export function checkInBody(args: LogCheckIn): Record<string, unknown> {
  return {
    entry_date: args.entryDate,
    weight: args.weight,
    neck: args.neck,
    waist: args.waist,
    hips: args.hips,
    steps: args.steps,
    height: args.height,
    body_fat_percentage: args.bodyFatPercentage,
    muscle_mass_kg: args.muscleMassKg,
    bone_mass_kg: args.boneMassKg,
    body_water_percentage: args.bodyWaterPercentage,
    bmr: args.bmr,
    resting_heart_rate: args.restingHeartRate,
  };
}

/** Read a food diary row. Missing names stay blank. A row without an id is skipped. */
export function foodEntryRecord(
  value: unknown,
  fallbackDate = "",
): FoodEntryRecord | null {
  const row = record(value);
  if (!row) return null;
  const id = pickText(row, ["id", "entry_id", "entryId"], 80);
  if (!id) return null;
  const food = record(row.food);
  const quantity = pickNumber(row, ["quantity"]);
  const servingSize = pickNumber(row, ["serving_size", "servingSize"]);
  const caloriesPerServing = pickNumber(row, ["calories", "calorie"]);
  const scale = quantity !== null && servingSize !== null && servingSize > 0
    ? quantity / servingSize
    : 1;
  return FoodEntry.parse({
    id,
    entryDate: pickText(row, ["entry_date", "entryDate", "date"], 10) ||
      fallbackDate,
    mealType: pickText(row, ["meal_type", "mealType"], 64),
    foodId: pickText(row, ["food_id", "foodId"], 80) ||
      pickText(food ?? {}, ["id"], 80),
    variantId: pickText(row, ["variant_id", "variantId"], 80),
    foodName: pickText(row, ["food_name", "foodName", "name"], 200) ||
      pickText(food ?? {}, ["name"], 200),
    quantity,
    unit: pickText(row, ["unit"], 32),
    calories: caloriesPerServing === null ? null : caloriesPerServing * scale,
    notes: pickText(row, ["notes"], 2_000),
    entryTime: pickText(row, ["entry_time", "entryTime"], 5),
    clientId: pickText(row, ["client_id", "clientId"], 80),
  });
}

/** Read an exercise diary row, including a session that nests its exercises. */
export function exerciseEntryRecords(
  value: unknown,
  fallbackDate = "",
): ExerciseEntryRecord[] {
  return rowsFrom(value, ["exercises", "entries", "exercise_entries"]).flatMap(
    (row) => {
      const id = pickText(row, ["id", "entry_id", "entryId"], 80);
      const exercise = record(row.exercise);
      const exerciseId = pickText(row, ["exercise_id", "exerciseId"], 80) ||
        pickText(exercise ?? {}, ["id"], 80);
      const exerciseName =
        pickText(row, ["exercise_name", "exerciseName", "name"], 200) ||
        pickText(exercise ?? {}, ["name"], 200);
      if (!id || (!exerciseId && !exerciseName)) return [];
      return [ExerciseEntry.parse({
        id,
        entryDate: pickText(row, ["entry_date", "entryDate", "date"], 10) ||
          fallbackDate,
        exerciseId,
        exerciseName,
        durationMinutes: pickNumber(row, [
          "duration_minutes",
          "durationMinutes",
        ]),
        caloriesBurned: pickNumber(row, [
          "calories_burned",
          "caloriesBurned",
          "calories",
        ]),
        distance: pickNumber(row, ["distance"]),
        reps: pickNumber(row, ["reps"]),
        weight: pickNumber(row, ["weight"]),
        sets: setsFrom(row.sets),
        notes: pickText(row, ["notes"], 2_000),
        entryTime: pickText(row, ["entry_time", "entryTime"], 5),
      })];
    },
  );
}

/** Read a returned water total, including numeric strings from PostgreSQL. */
export function waterTotal(value: unknown): number | null {
  return numberOrNull(value) ??
    pickNumber(record(value) ?? {}, ["water_ml", "waterMl", "waterIntake"]);
}

/** Read the daily water total. A bare number is the millilitre total. */
export function waterRecord(
  value: unknown,
  entryDate: string,
): WaterIntakeRecord {
  return WaterIntake.parse({
    entryDate,
    waterMl: Math.max(0, waterTotal(value) ?? 0),
  });
}

/** Read a check-in row. Null and 404 bodies are a date with `found: false`. */
export function checkInRecord(
  value: unknown,
  entryDate: string,
): CheckInRecord {
  const row = record(value) ?? {};
  const id = pickText(row, ["id"], 80);
  const measurements = {
    weight: pickNumber(row, ["weight"]),
    neck: pickNumber(row, ["neck"]),
    waist: pickNumber(row, ["waist"]),
    hips: pickNumber(row, ["hips"]),
    steps: pickNumber(row, ["steps"]),
    height: pickNumber(row, ["height"]),
    bodyFatPercentage: pickNumber(row, [
      "body_fat_percentage",
      "bodyFatPercentage",
    ]),
    muscleMassKg: pickNumber(row, ["muscle_mass_kg", "muscleMassKg"]),
    boneMassKg: pickNumber(row, ["bone_mass_kg", "boneMassKg"]),
    bodyWaterPercentage: pickNumber(row, [
      "body_water_percentage",
      "bodyWaterPercentage",
    ]),
    bmr: pickNumber(row, ["bmr"]),
    restingHeartRate: pickNumber(row, [
      "resting_heart_rate",
      "restingHeartRate",
    ]),
  };
  return CheckIn.parse({
    id,
    entryDate: pickText(row, ["entry_date", "entryDate"], 10) || entryDate,
    found: id !== "" ||
      Object.values(measurements).some((item) => item !== null),
    ...measurements,
  });
}

/** Sum numeric calories. Null calories contribute nothing. */
export function sumCalories(values: Array<number | null>): number {
  return values.reduce<number>((total, value) => total + (value ?? 0), 0);
}

/** Build the diary count record from the rows already normalized. */
export function diaryRecord(
  dateValue: string,
  fetchedAt: string,
  foods: FoodEntryRecord[],
  exercises: ExerciseEntryRecord[],
  water: WaterIntakeRecord,
  checkIn: CheckInRecord,
): DiaryRecord {
  return Diary.parse({
    date: dateValue,
    fetchedAt,
    foodCount: foods.length,
    exerciseCount: exercises.length,
    foodCalories: sumCalories(foods.map((food) => food.calories)),
    exerciseCalories: sumCalories(
      exercises.map((exercise) => exercise.caloriesBurned),
    ),
    waterMl: water.waterMl,
    checkInFound: checkIn.found,
  });
}

/** Read one library food. A row without an id is skipped. */
export function foodCatalogRecord(value: unknown): FoodCatalogRecord | null {
  const row = record(value);
  if (!row) return null;
  const id = pickText(row, ["id"], 80);
  const name = pickText(row, ["name", "food_name"], 200);
  if (!id || !name) return null;
  const variant = variantOf(row);
  return FoodCatalogItem.parse({
    id,
    name,
    brand: pickText(row, ["brand", "brand_name"], 200),
    variantId: pickText(variant ?? {}, ["id"], 80) ||
      pickText(row, ["default_variant_id", "variant_id", "variantId"], 80),
    calories: pickNumber(variant ?? row, ["calories"]),
    servingSize: pickNumber(variant ?? row, ["serving_size", "servingSize"]),
    servingUnit: pickText(variant ?? row, ["serving_unit", "servingUnit"], 32),
  });
}

/** Read one library exercise. A row without an id is skipped. */
export function exerciseCatalogRecord(
  value: unknown,
): ExerciseCatalogRecord | null {
  const row = record(value);
  if (!row) return null;
  const id = pickText(row, ["id"], 80);
  const name = pickText(row, ["name"], 200);
  if (!id || !name) return null;
  const muscles = row.muscle_groups ?? row.muscleGroups ?? row.muscles ??
    row.primary_muscles ?? row.primaryMuscles;
  const muscleGroup = Array.isArray(muscles)
    ? muscles.map((item) => text(item, 40)).filter(Boolean).join(", ")
    : text(muscles, 120);
  return ExerciseCatalogItem.parse({
    id,
    name,
    equipment: pickText(row, ["equipment"], 120) ||
      (Array.isArray(row.equipment_list)
        ? row.equipment_list.map((item) => text(item, 40)).filter(Boolean).join(
          ", ",
        )
        : ""),
    muscleGroup: muscleGroup.slice(0, 120),
    category: pickText(row, ["category", "exercise_type", "exerciseType"], 80),
  });
}

/** Take a list body, or the first array found under a known envelope key. */
export function listRows(value: unknown, keys: string[]): unknown[] {
  if (Array.isArray(value)) return value;
  const row = record(value);
  if (!row) return [];
  for (const key of keys) {
    if (Array.isArray(row[key])) return row[key];
  }
  return [];
}
