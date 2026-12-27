import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { apiMethods } from "./api.ts";
import { routes } from "./routes.ts";
import { model } from "./sparkyfitness.ts";

const globalArgs = {
  baseUrl: "https://sparky.example.test",
  apiKey: "test-key",
};
const id = "11111111-1111-4111-8111-111111111111";
const context = {
  globalArgs,
  writeResource: (_spec: string, name: string) => Promise.resolve({ name }),
};

Deno.test("each catalog method dispatches its registered verb and path without leaking globals", async () => {
  const original = globalThis.fetch;
  const lines = routes.trim().split("\n");
  assertEquals(lines.length, 886);
  try {
    for (const line of lines) {
      const [name, verb, route] = line.split(" ");
      const input: Record<string, string> = { ...globalArgs };
      const path = route.replace(/:(\w+)/g, (_, key) => {
        input[key] = "a b";
        return "a%20b";
      });
      assert(Object.hasOwn(model.methods, name));
      let called = false;
      globalThis.fetch = (url, init) => {
        called = true;
        assertEquals(String(url), globalArgs.baseUrl + path);
        assertEquals(init?.method, verb);
        assertEquals(init?.body, undefined);
        return Promise.resolve(new Response(null, { status: 204 }));
      };
      await apiMethods[name].execute(input, context);
      assert(called);
    }
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("meal servings use model v2 and DELETE mode stays in the query", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (url, init) => {
      if (init?.method === "POST") {
        assertEquals(String(url), globalArgs.baseUrl + "/api/food-entry-meals");
        assertEquals(
          new Headers(init.headers).get("x-meal-model-version"),
          "2",
        );
        assertEquals(JSON.parse(String(init.body)), {
          entry_date: "2026-12-28",
          meal_type: "lunch",
          meal_template_id: id,
          quantity: 2,
          unit: "serving",
        });
      } else {
        assertEquals(
          String(url),
          globalArgs.baseUrl + "/api/foods/" + id + "?mode=hide",
        );
        assertEquals(init?.body, undefined);
      }
      return Promise.resolve(Response.json({ id }));
    };
    await apiMethods.logMeal.execute({
      mealId: id,
      entryDate: "2026-12-28",
      mealType: "lunch",
      servings: 2,
    }, context);
    await apiMethods.deleteFood.execute({ id, mode: "hide" }, context);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("check-in uploads use multipart and reject path traversal before sending", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (_url, init) => {
      assert(init?.body instanceof FormData);
      const photo = init.body.get("photo");
      assert(photo instanceof File);
      assertEquals(photo.size, 3);
      assertEquals(photo.type, "image/png");
      return Promise.resolve(Response.json({ id }));
    };
    const upload = apiMethods.apiPostMeasurementsCheckInPhotosByDateByType;
    const args = {
      date: "2026-12-28",
      type: "front",
      files: [{
        field: "photo",
        filename: "check.png",
        base64: "YWJj",
        contentType: "image/png",
      }],
    };
    await upload.execute(args, context);
    await assertRejects(
      () => upload.execute({ ...args, type: ".." }, context),
      Error,
      "one path segment",
    );
  } finally {
    globalThis.fetch = original;
  }
});
