import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.19";
import { redact, sparkyProbe, sparkySend } from "./client.ts";
import {
  checkInRecord,
  diaryRecord,
  exerciseCatalogRecord,
  exerciseEntryBody,
  exerciseEntryRecords,
  foodCatalogRecord,
  foodEntryBody,
  foodEntryRecord,
  LogCheckInArgs,
  LogExerciseArgs,
  LogFoodArgs,
  resourceName,
  waterRecord,
} from "./records.ts";
import { model as behavior } from "./sparkyfitness.ts";

const apiKey = "sparky-test-key";
const foodId = "11111111-1111-4111-8111-111111111111";
const exerciseId = "22222222-2222-4222-8222-222222222222";
const variantId = "44444444-4444-4444-8444-444444444444";
const entryId = "33333333-3333-4333-8333-333333333333";

type Call = {
  url: string;
  method: string;
  body: unknown;
  authorization: string | null;
};

function install(handler: (call: Call) => { status: number; body: unknown }) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const call = {
      url: String(url),
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : null,
      authorization: new Headers(init?.headers).get("Authorization"),
    };
    calls.push(call);
    const result = handler(call);
    const payload = result.body === undefined || result.body === null
      ? null
      : JSON.stringify(result.body);
    return Promise.resolve(new Response(payload, { status: result.status }));
  };
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function context() {
  const written: Array<
    { spec: string; name: string; data: Record<string, unknown> }
  > = [];
  const deleted: string[] = [];
  return {
    written,
    deleted,
    value: {
      globalArgs: {
        baseUrl: "https://sparky.example.test/",
        apiKey,
      },
      writeResource: (
        spec: string,
        name: string,
        data: Record<string, unknown>,
      ) => {
        written.push({ spec, name, data });
        return Promise.resolve({ name });
      },
      deleteResource: (name: string) => {
        deleted.push(name);
        return Promise.resolve();
      },
    },
  };
}

Deno.test("redact removes the API key and collapses whitespace", () => {
  assertEquals(
    redact(`no ${apiKey}\nplease`, [apiKey]),
    "no [REDACTED] please",
  );
});

Deno.test("sparkySend posts JSON with a bearer token and hides the key on failure", async () => {
  const http = install((call) => {
    if (call.url.endsWith("/api/food-entries") && call.method === "POST") {
      return { status: 401, body: { error: `bad ${apiKey}` } };
    }
    return { status: 500, body: { error: "unexpected" } };
  });
  try {
    const error = await assertRejects(() =>
      sparkySend(
        { baseUrl: "https://sparky.example.test/", apiKey },
        {
          method: "POST",
          path: "/api/food-entries",
          body: { food_id: foodId },
        },
      )
    );
    assert(error instanceof Error);
    assertStringIncludes(error.message, "failed (401)");
    assertEquals(error.message.includes(apiKey), false);
    assertEquals(http.calls[0].authorization, `Bearer ${apiKey}`);
    assertEquals(
      http.calls[0].url,
      "https://sparky.example.test/api/food-entries",
    );
  } finally {
    http.restore();
  }
});

Deno.test("food and exercise bodies use the v1.14.1 field names", () => {
  assertEquals(
    foodEntryBody({
      foodId,
      variantId,
      entryDate: "2026-12-08",
      mealType: "breakfast",
      quantity: 80,
      unit: "g",
      notes: "oats",
    }, entryId),
    {
      food_id: foodId,
      variant_id: variantId,
      meal_type: "breakfast",
      quantity: 80,
      unit: "g",
      entry_date: "2026-12-08",
      entry_time: undefined,
      notes: "oats",
      client_id: entryId,
    },
  );
  assertEquals(
    exerciseEntryBody({
      exerciseId,
      entryDate: "2026-12-08",
      durationMinutes: 30,
      notes: "",
    }).exercise_id,
    exerciseId,
  );
});

Deno.test("log arguments reject an empty exercise and an empty check-in", () => {
  assertEquals(
    LogFoodArgs.safeParse({
      foodId,
      entryDate: "2026-12-08",
      mealType: "breakfast",
      quantity: 80,
      unit: "g",
    }).success,
    false,
  );
  assertEquals(
    LogExerciseArgs.safeParse({
      exerciseId,
      entryDate: "2026-12-08",
      notes: "",
    }).success,
    false,
  );
  assertEquals(
    LogCheckInArgs.safeParse({ entryDate: "2026-12-08" }).success,
    false,
  );
  assertEquals(
    LogExerciseArgs.safeParse({
      exerciseId,
      entryDate: "2026-12-08",
      durationMinutes: 20,
      notes: "",
    }).success,
    true,
  );
});

Deno.test("records read diary rows and ignore a row without an id", () => {
  const food = foodEntryRecord({
    id: entryId,
    food_id: foodId,
    food_name: "Oats",
    meal_type: "breakfast",
    quantity: "80",
    unit: "g",
    calories: "150",
    entry_date: "2026-12-08",
  });
  assertEquals(food?.foodName, "Oats");
  assertEquals(food?.quantity, 80);
  assertEquals(food?.calories, 150);
  assertEquals(foodEntryRecord({ food_name: "No id" }), null);

  const exercises = exerciseEntryRecords({
    exercises: [{
      id: entryId,
      exercise_id: exerciseId,
      name: "Bench Press",
      duration_minutes: 20,
      sets: [{ reps: 10, weight: 60, duration: 30 }],
    }],
  }, "2026-12-08");
  assertEquals(exercises[0].exerciseName, "Bench Press");
  assertEquals(exercises[0].sets[0].durationSeconds, 30);

  const catalog = foodCatalogRecord({
    id: foodId,
    name: "Oats",
    brand: "Home",
    variants: [
      { id: entryId, serving_size: 80, serving_unit: "g", calories: 300 },
      {
        id: variantId,
        is_default: true,
        serving_size: 40,
        serving_unit: "g",
        calories: 150,
      },
    ],
  });
  assertEquals(catalog?.variantId, variantId);
  assertEquals(catalog?.calories, 150);
  assertEquals(catalog?.servingUnit, "g");
  assertEquals(
    exerciseCatalogRecord({
      id: exerciseId,
      name: "Row",
      muscle_groups: ["back", "arms"],
    })?.muscleGroup,
    "back, arms",
  );
  assertEquals(
    exerciseCatalogRecord({
      id: exerciseId,
      name: "Squat",
      primary_muscles: ["quadriceps"],
    })?.muscleGroup,
    "quadriceps",
  );
});

Deno.test("diary totals skip null calories and a missing check-in", () => {
  const food = foodEntryRecord({
    id: entryId,
    calories: null,
    entry_date: "2026-12-08",
  });
  assert(food);
  const diary = diaryRecord(
    "2026-12-08",
    "2026-12-08T00:00:00.000Z",
    [food],
    [],
    waterRecord({ water_ml: "250.5" }, "2026-12-08"),
    checkInRecord(null, "2026-12-08"),
  );
  assertEquals(diary.foodCalories, 0);
  assertEquals(diary.waterMl, 250.5);
  assertEquals(diary.checkInFound, false);
  assertEquals(resourceName("food-entry", entryId), `food-entry-${entryId}`);
});

Deno.test("logFood stores the created row and does not store a failed response", async () => {
  const created = context();
  const http = install((call) => {
    assertEquals(call.authorization, `Bearer ${apiKey}`);
    return {
      status: 201,
      body: {
        id: entryId,
        food_id: foodId,
        food_name: "Oats",
        meal_type: "breakfast",
        quantity: 80,
        unit: "g",
        serving_size: "40",
        calories: "150",
        entry_date: "2026-12-08",
        client_id: (call.body as { client_id: string }).client_id,
      },
    };
  });
  try {
    const result = await behavior.methods.logFood.execute({
      foodId,
      variantId,
      entryDate: "2026-12-08",
      mealType: "breakfast",
      quantity: 80,
      unit: "g",
      notes: "",
    }, created.value);
    assertEquals(result.dataHandles[0].name, `food-entry-${entryId}`);
    assertEquals(created.written[0].spec, "foodEntry");
    assertEquals(created.written[0].data.foodName, "Oats");
    assertEquals(created.written[0].data.calories, 300);
  } finally {
    http.restore();
  }

  const failed = context();
  const denied = install(() => ({
    status: 403,
    body: { error: `no ${apiKey}` },
  }));
  try {
    const error = await assertRejects(() =>
      behavior.methods.logFood.execute({
        foodId,
        variantId,
        entryDate: "2026-12-08",
        mealType: "breakfast",
        quantity: 80,
        unit: "g",
        notes: "",
      }, failed.value)
    );
    assert(error instanceof Error);
    assertEquals(error.message.includes(apiKey), false);
    assertEquals(failed.written.length, 0);
  } finally {
    denied.restore();
  }
});

Deno.test("logExercise reuses the entry id and stores the original replayed row", async () => {
  const ctx = context();
  let calls = 0;
  const http = install((call) => {
    assertEquals(call.method, "POST");
    assertEquals((call.body as { id: string }).id, entryId);
    return {
      status: calls++ === 0 ? 201 : 200,
      body: {
        id: entryId,
        exercise_id: exerciseId,
        entry_date: "2026-12-08",
        duration_minutes: 20,
        notes: "",
      },
    };
  });
  try {
    const args = LogExerciseArgs.parse({
      exerciseId,
      entryDate: "2026-12-08",
      clientId: entryId,
      durationMinutes: 20,
    });
    await behavior.methods.logExercise.execute(args, ctx.value);
    await behavior.methods.logExercise.execute({
      ...args,
      durationMinutes: 30,
      notes: "retry",
      caloriesBurned: 100,
    }, ctx.value);
    assertEquals(ctx.written[0].name, `exercise-entry-${entryId}`);
    assertEquals(ctx.written[1], ctx.written[0]);
  } finally {
    http.restore();
  }
});

Deno.test("logCheckIn sends null clears and stores all check-in measurements", async () => {
  const ctx = context();
  const http = install((call) => {
    assertEquals(call.body, {
      entry_date: "2026-12-08",
      waist: null,
      muscle_mass_kg: 40,
      bone_mass_kg: 3,
      body_water_percentage: 58,
      bmr: 1550,
      resting_heart_rate: 60,
    });
    return {
      status: 200,
      body: { ...(call.body as object), id: entryId, weight: "75.5" },
    };
  });
  try {
    const args = LogCheckInArgs.parse({
      entryDate: "2026-12-08",
      waist: null,
      muscleMassKg: 40,
      boneMassKg: 3,
      bodyWaterPercentage: 58,
      bmr: 1550,
      restingHeartRate: 60,
    });
    assert(
      LogCheckInArgs.safeParse({ entryDate: args.entryDate, waist: null })
        .success,
    );
    await behavior.methods.logCheckIn.execute(args, ctx.value);
    assertEquals(ctx.written[0].data, {
      id: entryId,
      entryDate: args.entryDate,
      found: true,
      weight: 75.5,
      neck: null,
      waist: null,
      hips: null,
      steps: null,
      height: null,
      bodyFatPercentage: null,
      muscleMassKg: 40,
      boneMassKg: 3,
      bodyWaterPercentage: 58,
      bmr: 1550,
      restingHeartRate: 60,
    });
  } finally {
    http.restore();
  }
});

Deno.test("logWater recovers the total on replay after a lost response", async () => {
  const ctx = context();
  const logged = new Set<string>();
  const http = install((call) => {
    assertEquals(call.method, "POST");
    assertEquals(
      new URL(call.url).pathname,
      "/api/v2/measurements/water-intake/custom",
    );
    const body = call.body as { client_id: string; water_ml: number };
    assertEquals(body.client_id, entryId);
    const replayed = logged.has(body.client_id);
    logged.add(body.client_id);
    if (!replayed) throw new TypeError("Connection closed after insert");
    return {
      status: 200,
      body: { water_ml: String(500 + logged.size * body.water_ml) },
    };
  });
  try {
    const args = { entryDate: "2026-12-08", waterMl: 250, clientId: entryId };
    await assertRejects(() =>
      behavior.methods.logWater.execute(args, ctx.value)
    );
    assertEquals(ctx.written.length, 0);
    await behavior.methods.logWater.execute(args, ctx.value);
    assertEquals(http.calls.length, 2);
    assertEquals(ctx.written[0].name, "water-2026-12-08");
    assertEquals(ctx.written[0].data.waterMl, 750);
  } finally {
    http.restore();
  }
});

Deno.test("getDiary stores each row and an empty check-in", async () => {
  const ctx = context();
  const http = install((call) => {
    const path = new URL(call.url).pathname;
    if (path === "/api/food-entries/by-date/2026-12-08") {
      return {
        status: 200,
        body: [{
          id: entryId,
          food_name: "Oats",
          quantity: "80",
          serving_size: "40",
          calories: "150",
          entry_date: "2026-12-08",
        }],
      };
    }
    if (path === "/api/exercise-entries/by-date") {
      return {
        status: 200,
        body: [{
          id: exerciseId,
          exercise_name: "Walk",
          calories_burned: 90,
          entry_date: "2026-12-08",
        }],
      };
    }
    if (path === "/api/v2/measurements/water-intake/2026-12-08") {
      return { status: 200, body: { water_ml: 500 } };
    }
    if (path === "/api/measurements/check-in/2026-12-08") {
      return { status: 404, body: { error: "not found" } };
    }
    return { status: 500, body: { error: path } };
  });
  try {
    await behavior.methods.getDiary.execute({ date: "2026-12-08" }, ctx.value);
    const specs = ctx.written.map((item) => item.spec).sort();
    assertEquals(specs, [
      "checkIn",
      "diary",
      "exerciseEntry",
      "foodEntry",
      "waterIntake",
    ]);
    const diary = ctx.written.find((item) => item.spec === "diary");
    assertEquals(diary?.data.foodCount, 1);
    assertEquals(diary?.data.foodCalories, 300);
    assertEquals(diary?.data.exerciseCalories, 90);
    assertEquals(diary?.data.waterMl, 500);
    assertEquals(diary?.data.checkInFound, false);
  } finally {
    http.restore();
  }
});

Deno.test("searchFoods keeps the limit and deleteFoodEntry removes the stored row", async () => {
  const ctx = context();
  const http = install((call) => {
    if (call.method === "GET") {
      return {
        status: 200,
        body: {
          searchResults: [
            { id: foodId, name: "Oats", default_variant: { id: variantId } },
            { id: exerciseId, name: "Other" },
            { name: "missing id" },
          ],
        },
      };
    }
    return { status: 204, body: null };
  });
  try {
    await behavior.methods.searchFoods.execute(
      { query: "oat", limit: 1 },
      ctx.value,
    );
    assertEquals(ctx.written.map((item) => item.spec), [
      "searchReceipt",
      "food",
    ]);
    assertEquals(ctx.written[0].data.truncated, true);
    assertEquals(ctx.written[0].data.ids, [foodId]);
    assertEquals(ctx.written[1].data.variantId, variantId);
    await behavior.methods.deleteFoodEntry.execute({ id: entryId }, ctx.value);
    assertEquals(ctx.deleted, [`food-entry-${entryId}`]);
    assertEquals(http.calls[1].method, "DELETE");
  } finally {
    http.restore();
  }
});

Deno.test("api-ready fails when the key is rejected and passes when search succeeds", async () => {
  const denied = install((call) => {
    const path = new URL(call.url).pathname;
    if (path === "/api/health") return { status: 200, body: { ok: true } };
    return { status: 401, body: { error: "unauthorized" } };
  });
  try {
    const result = await behavior.checks["api-ready"].execute({
      globalArgs: { baseUrl: "https://sparky.example.test", apiKey },
    });
    assertEquals(result.pass, false);
    assertEquals(result.errors?.[0].includes(apiKey), false);
  } finally {
    denied.restore();
  }

  const ready = install(() => ({ status: 200, body: [] }));
  try {
    const failure = await sparkyProbe({
      baseUrl: "https://sparky.example.test",
      apiKey,
    });
    assertEquals(failure, null);
  } finally {
    ready.restore();
  }
});
