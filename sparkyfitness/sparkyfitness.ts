/**
 * Drive a SparkyFitness diary from swamp.
 *
 * Log food, exercise, water, and check-in measurements, then read them back
 * as one resource per row. Library search writes one catalog resource per
 * match so `swamp data query` can filter it. The API key stays in the vault.
 *
 * Targets SparkyFitness server v1.13.2. Food creates accept `client_id` and
 * return the original row when that id is repeated. Exercise creates always
 * add a new diary row.
 *
 * @module
 */
import { z } from "npm:zod@4.1.12";
import { sparkyProbe, sparkySend, type SparkyTarget } from "./client.ts";
import {
  CheckIn,
  checkInBody,
  checkInRecord,
  Diary,
  DiaryArgs,
  diaryRecord,
  EntryIdArgs,
  ExerciseCatalogItem,
  type ExerciseCatalogRecord,
  exerciseCatalogRecord,
  ExerciseEntry,
  exerciseEntryBody,
  type ExerciseEntryRecord,
  exerciseEntryRecords,
  FoodCatalogItem,
  type FoodCatalogRecord,
  foodCatalogRecord,
  FoodEntry,
  foodEntryBody,
  type FoodEntryRecord,
  foodEntryRecord,
  listRows,
  LogCheckInArgs,
  LogExerciseArgs,
  LogFoodArgs,
  LogWaterArgs,
  resourceName,
  SearchArgs,
  searchPageTruncated,
  SearchReceipt,
  type SearchReceiptRecord,
  waterBody,
  WaterIntake,
  waterRecord,
} from "./records.ts";

const GlobalArgs = z.object({
  baseUrl: z.url(),
  apiKey: z.string().min(1).meta({ sensitive: true }),
});

type Globals = z.infer<typeof GlobalArgs>;

interface Write {
  (
    spec: string,
    name: string,
    data: Record<string, unknown>,
  ): Promise<{ name: string }>;
}

interface MethodContext {
  globalArgs: Globals;
  signal?: AbortSignal;
  writeResource: Write;
  deleteResource?: (name: string) => Promise<void>;
}

interface CheckContext {
  globalArgs: Globals;
  signal?: AbortSignal;
}

const resource = {
  description: "",
  lifetime: "infinite" as const,
  garbageCollection: 30,
};

function data(value: object): Record<string, unknown> {
  return { ...value };
}

function targetOf(globals: Globals, signal?: AbortSignal): SparkyTarget {
  return { baseUrl: globals.baseUrl, apiKey: globals.apiKey, signal };
}

async function writeFood(
  write: Write,
  row: FoodEntryRecord,
): Promise<{ name: string }> {
  return await write(
    "foodEntry",
    resourceName("food-entry", row.id),
    data(FoodEntry.parse(row)),
  );
}

async function writeExercise(
  write: Write,
  row: ExerciseEntryRecord,
): Promise<{ name: string }> {
  return await write(
    "exerciseEntry",
    resourceName("exercise-entry", row.id),
    data(ExerciseEntry.parse(row)),
  );
}

/** Log one food row. Pass `clientId` to make a repeated call return the same entry. */
async function logFood(
  args: z.infer<typeof LogFoodArgs>,
  context: MethodContext,
) {
  const clientId = args.clientId ?? crypto.randomUUID();
  const response = await sparkySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "POST",
      path: "/api/food-entries",
      body: foodEntryBody(args, clientId),
    },
  );
  const row = foodEntryRecord(response.body, args.entryDate);
  if (!row) throw new Error("SparkyFitness food entry response had no id");
  const handle = await writeFood(context.writeResource, {
    ...row,
    entryDate: row.entryDate || args.entryDate,
    mealType: row.mealType || args.mealType,
    foodId: row.foodId || args.foodId,
    variantId: row.variantId || args.variantId || "",
    quantity: row.quantity ?? args.quantity,
    unit: row.unit || args.unit,
    notes: row.notes || args.notes,
    entryTime: row.entryTime || args.entryTime || "",
    clientId: row.clientId || clientId,
  });
  return { dataHandles: [handle] };
}

/** Log one exercise row. Each call adds a diary row, including a repeat of the same exercise. */
async function logExercise(
  args: z.infer<typeof LogExerciseArgs>,
  context: MethodContext,
) {
  const response = await sparkySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "POST",
      path: "/api/exercise-entries",
      body: exerciseEntryBody(args),
    },
  );
  const [row] = exerciseEntryRecords(response.body, args.entryDate);
  if (!row) throw new Error("SparkyFitness exercise entry response had no id");
  const handle = await writeExercise(context.writeResource, {
    ...row,
    entryDate: row.entryDate || args.entryDate,
    exerciseId: row.exerciseId || args.exerciseId,
    exerciseName: row.exerciseName || args.exerciseName || "",
    durationMinutes: row.durationMinutes ?? args.durationMinutes ?? null,
    caloriesBurned: row.caloriesBurned ?? args.caloriesBurned ?? null,
    distance: row.distance ?? args.distance ?? null,
    reps: row.reps ?? args.reps ?? null,
    weight: row.weight ?? args.weight ?? null,
    sets: row.sets.length > 0 ? row.sets : (args.sets ?? []).map((set) => ({
      reps: set.reps ?? null,
      weight: set.weight ?? null,
      durationSeconds: set.duration ?? null,
    })),
    notes: row.notes || args.notes,
    entryTime: row.entryTime || args.entryTime || "",
  });
  return { dataHandles: [handle] };
}

/** Log a millilitre amount, then store that date's water total. */
async function logWater(
  args: z.infer<typeof LogWaterArgs>,
  context: MethodContext,
) {
  const clientId = args.clientId ?? crypto.randomUUID();
  const target = targetOf(context.globalArgs, context.signal);
  await sparkySend(target, {
    method: "POST",
    path: "/api/v2/measurements/water-intake/custom",
    body: waterBody(args, clientId),
  });
  const current = await sparkySend(target, {
    method: "GET",
    path: `/api/v2/measurements/water-intake/${args.entryDate}`,
  });
  const row = waterRecord(current.body, args.entryDate);
  const handle = await context.writeResource(
    "waterIntake",
    resourceName("water", args.entryDate),
    data(WaterIntake.parse(row)),
  );
  return { dataHandles: [handle] };
}

/** Upsert check-in measurements for one date. */
async function logCheckIn(
  args: z.infer<typeof LogCheckInArgs>,
  context: MethodContext,
) {
  const response = await sparkySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "POST",
      path: "/api/measurements/check-in",
      body: checkInBody(args),
    },
  );
  const row = checkInRecord(response.body, args.entryDate);
  const stored = CheckIn.parse({
    ...row,
    found: true,
    entryDate: row.entryDate || args.entryDate,
    weight: row.weight ?? args.weight ?? null,
    neck: row.neck ?? args.neck ?? null,
    waist: row.waist ?? args.waist ?? null,
    hips: row.hips ?? args.hips ?? null,
    steps: row.steps ?? args.steps ?? null,
    height: row.height ?? args.height ?? null,
    bodyFatPercentage: row.bodyFatPercentage ?? args.bodyFatPercentage ?? null,
  });
  const handle = await context.writeResource(
    "checkIn",
    resourceName("checkin", stored.entryDate),
    data(stored),
  );
  return { dataHandles: [handle] };
}

/** Read food, exercise, water, and check-in for one date and store each row. */
async function getDiary(
  args: z.infer<typeof DiaryArgs>,
  context: MethodContext,
) {
  const target = targetOf(context.globalArgs, context.signal);
  const date = args.date;
  const [foodsResponse, exercisesResponse, waterResponse, checkInResponse] =
    await Promise.all([
      sparkySend(target, {
        method: "GET",
        path: `/api/food-entries/by-date/${date}`,
      }),
      sparkySend(target, {
        method: "GET",
        path: "/api/exercise-entries/by-date",
        query: { selectedDate: date },
      }),
      sparkySend(target, {
        method: "GET",
        path: `/api/v2/measurements/water-intake/${date}`,
      }),
      sparkySend(target, {
        method: "GET",
        path: `/api/measurements/check-in/${date}`,
        allow: [404],
      }),
    ]);
  const foods = listRows(foodsResponse.body, ["entries", "foodEntries"])
    .flatMap((item) => {
      const row = foodEntryRecord(item, date);
      return row ? [row] : [];
    });
  const exercises = exerciseEntryRecords(exercisesResponse.body, date);
  const water = waterRecord(waterResponse.body, date);
  const checkIn = checkInResponse.status === 404
    ? checkInRecord(null, date)
    : checkInRecord(checkInResponse.body, date);
  const fetchedAt = new Date().toISOString();
  const handles = [
    await context.writeResource(
      "diary",
      resourceName("diary", date),
      data(diaryRecord(date, fetchedAt, foods, exercises, water, checkIn)),
    ),
    await context.writeResource(
      "waterIntake",
      resourceName("water", date),
      data(water),
    ),
    await context.writeResource(
      "checkIn",
      resourceName("checkin", date),
      data(checkIn),
    ),
  ];
  for (const food of foods) {
    handles.push(await writeFood(context.writeResource, food));
  }
  for (const exercise of exercises) {
    handles.push(await writeExercise(context.writeResource, exercise));
  }
  return { dataHandles: handles };
}

async function searchCatalog<T extends { id: string }>(
  context: MethodContext,
  kind: SearchReceiptRecord["kind"],
  spec: string,
  prefix: string,
  query: string,
  limit: number,
  path: string,
  queryName: string,
  envelope: string[],
  read: (value: unknown) => T | null,
  schema: z.ZodType<T>,
) {
  const response = await sparkySend(
    targetOf(context.globalArgs, context.signal),
    {
      method: "GET",
      path,
      query: kind === "food"
        ? { name: query, broadMatch: true, checkCustom: true, limit }
        : { [queryName]: query },
    },
  );
  const rows = listRows(response.body, envelope);
  const matches = rows.flatMap((item) => {
    const record = read(item);
    return record ? [record] : [];
  });
  const kept = matches.slice(0, limit);
  const sentLimit = kind === "food" ? limit : undefined;
  const receipt = SearchReceipt.parse({
    kind,
    query,
    fetchedAt: new Date().toISOString(),
    count: kept.length,
    returned: rows.length,
    truncated: matches.length > kept.length ||
      searchPageTruncated(rows.length, limit, sentLimit, response.body),
    ids: kept.map((item) => item.id),
  });
  const handles = [
    await context.writeResource(
      "searchReceipt",
      resourceName("search", kind),
      data(receipt),
    ),
  ];
  for (const item of kept) {
    handles.push(
      await context.writeResource(
        spec,
        resourceName(prefix, item.id),
        data(schema.parse(item)),
      ),
    );
  }
  return { dataHandles: handles };
}

/** Search the food library and store one resource per match. */
async function searchFoods(
  args: z.infer<typeof SearchArgs>,
  context: MethodContext,
) {
  return await searchCatalog<FoodCatalogRecord>(
    context,
    "food",
    "food",
    "food",
    args.query,
    args.limit,
    "/api/foods",
    "name",
    ["searchResults", "foods", "items"],
    foodCatalogRecord,
    FoodCatalogItem,
  );
}

/** Search the exercise library and store one resource per match. */
async function searchExercises(
  args: z.infer<typeof SearchArgs>,
  context: MethodContext,
) {
  return await searchCatalog<ExerciseCatalogRecord>(
    context,
    "exercise",
    "exercise",
    "exercise",
    args.query,
    args.limit,
    "/api/exercises/search",
    "searchTerm",
    ["exercises", "items"],
    exerciseCatalogRecord,
    ExerciseCatalogItem,
  );
}

/** Delete a food diary row and its stored resource. A missing row is success. */
async function deleteFoodEntry(
  args: z.infer<typeof EntryIdArgs>,
  context: MethodContext,
) {
  await sparkySend(targetOf(context.globalArgs, context.signal), {
    method: "DELETE",
    path: `/api/food-entries/${args.id}`,
    allow: [404],
  });
  await context.deleteResource?.(resourceName("food-entry", args.id));
  return { dataHandles: [] };
}

/** Delete an exercise diary row and its stored resource. A missing row is success. */
async function deleteExerciseEntry(
  args: z.infer<typeof EntryIdArgs>,
  context: MethodContext,
) {
  await sparkySend(targetOf(context.globalArgs, context.signal), {
    method: "DELETE",
    path: `/api/exercise-entries/${args.id}`,
    allow: [404],
  });
  await context.deleteResource?.(resourceName("exercise-entry", args.id));
  return { dataHandles: [] };
}

/** Model for the signed-in user's SparkyFitness diary. */
export const model = {
  type: "@jamesakeech/sparkyfitness",
  version: "2026.12.16.2",
  upgrades: [{
    toVersion: "2026.12.16.1",
    description: "A full food-search page is marked truncated",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }, {
    toVersion: "2026.12.16.2",
    description:
      "The live API check runs only before diary writes; global arguments are unchanged",
    upgradeAttributes: (previous: Record<string, unknown>) => previous,
  }],
  globalArguments: GlobalArgs,
  resources: {
    foodEntry: {
      ...resource,
      description: "One SparkyFitness food diary row",
      schema: FoodEntry,
    },
    exerciseEntry: {
      ...resource,
      description: "One SparkyFitness exercise diary row",
      schema: ExerciseEntry,
    },
    waterIntake: {
      ...resource,
      description: "Water total for one date, in millilitres",
      schema: WaterIntake,
    },
    checkIn: {
      ...resource,
      description: "Check-in measurements for one date",
      schema: CheckIn,
    },
    diary: {
      ...resource,
      description: "Food, exercise, water, and check-in counts for one date",
      schema: Diary,
    },
    food: {
      ...resource,
      description: "One food from the SparkyFitness library",
      schema: FoodCatalogItem,
    },
    exercise: {
      ...resource,
      description: "One exercise from the SparkyFitness library",
      schema: ExerciseCatalogItem,
    },
    searchReceipt: {
      ...resource,
      description: "Latest food or exercise library search",
      schema: SearchReceipt,
    },
  },
  checks: {
    "api-ready": {
      description: "SparkyFitness answers /api/health and accepts the API key",
      labels: ["live"],
      appliesTo: ["logFood", "logExercise", "logWater", "logCheckIn"],
      execute: async (context: CheckContext) => {
        const failure = await sparkyProbe(
          targetOf(context.globalArgs, context.signal),
        );
        if (failure) return { pass: false, errors: [failure] };
        return { pass: true };
      },
    },
  },
  methods: {
    logFood: {
      description:
        "Add a food diary entry. clientId makes a repeat return the same row",
      arguments: LogFoodArgs,
      execute: logFood,
    },
    logExercise: {
      description: "Add an exercise diary entry",
      arguments: LogExerciseArgs,
      execute: logExercise,
    },
    logWater: {
      description:
        "Log a water amount in millilitres and store that date's total",
      arguments: LogWaterArgs,
      execute: logWater,
    },
    logCheckIn: {
      description: "Save check-in measurements for one date",
      arguments: LogCheckInArgs,
      execute: logCheckIn,
    },
    getDiary: {
      description: "Read food, exercise, water, and check-in rows for one date",
      kind: "read" as const,
      arguments: DiaryArgs,
      execute: getDiary,
    },
    searchFoods: {
      description: "Search the food library and store one resource per match",
      kind: "list" as const,
      arguments: SearchArgs,
      execute: searchFoods,
    },
    searchExercises: {
      description:
        "Search the exercise library and store one resource per match",
      kind: "list" as const,
      arguments: SearchArgs,
      execute: searchExercises,
    },
    deleteFoodEntry: {
      description: "Delete a food diary entry by id",
      arguments: EntryIdArgs,
      execute: deleteFoodEntry,
    },
    deleteExerciseEntry: {
      description: "Delete an exercise diary entry by id",
      arguments: EntryIdArgs,
      execute: deleteExerciseEntry,
    },
  },
};
