import { z } from "npm:zod@4.1.12";

const id = z.uuid();
const label = z.string().trim().min(1);
const positive = z.number().positive();
const nutrient = z.number().nonnegative().nullish();
const entryTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullish();
const byId = z.object({ id });

const nutrients = {
  calories: nutrient,
  protein: nutrient,
  carbs: nutrient,
  fat: nutrient,
  saturatedFat: nutrient,
  polyunsaturatedFat: nutrient,
  monounsaturatedFat: nutrient,
  transFat: nutrient,
  cholesterol: nutrient,
  sodium: nutrient,
  potassium: nutrient,
  dietaryFiber: nutrient,
  sugars: nutrient,
  addedSugars: nutrient,
  vitaminA: nutrient,
  vitaminC: nutrient,
  calcium: nutrient,
  iron: nutrient,
  caffeineMg: nutrient,
  waterMl: nutrient,
  alcoholG: nutrient,
  glycemicIndex: z.string().nullish(),
  customNutrients: z.record(z.string(), z.number().nonnegative().nullable())
    .nullish(),
};

const serving = {
  ...nutrients,
  servingSize: positive,
  servingUnit: label,
  abvPercent: z.number().min(0).max(100).nullish(),
  allergens: z.array(z.string()).nullish(),
  traces: z.array(z.string()).nullish(),
};

const foodDetails = z.object({
  name: label,
  brand: z.string().nullish(),
  barcode: z.string().nullish(),
  notes: z.string().nullish(),
  images: z.array(z.string()).optional(),
  isCustom: z.boolean().optional(),
  isQuickFood: z.boolean().optional(),
  sharedWithPublic: z.boolean().optional(),
  fruitVegLegumePercent: z.number().min(0).max(100).nullish(),
  nutriScoreCategory: z.enum([
    "general",
    "beverage",
    "fat_oil_nut",
    "cheese",
    "red_meat",
  ]).nullish(),
});
const food = foodDetails.extend(serving);

const variant = z.object({ ...serving, isDefault: z.boolean().optional() });
const portion = z.object({ quantity: positive, unit: label });
const savedIngredient = portion.extend({
  itemType: z.enum(["food", "meal"]).optional(),
  foodId: id.nullish(),
  variantId: id.nullish(),
  childMealId: id.nullish(),
});
const minutes = z.int().min(0).max(10080).nullish();
const savedMeal = z.object({
  name: label,
  description: z.string().nullish(),
  notes: z.string().nullish(),
  isPublic: z.boolean().optional(),
  servingSize: positive.optional(),
  servingUnit: label.optional(),
  totalServings: positive.optional(),
  images: z.array(z.string()).optional(),
  foods: z.array(savedIngredient).optional(),
  prepMinutes: minutes,
  cookMinutes: minutes,
  sourceUrl: z.url({ protocol: /^https?$/ }).max(2048).nullish(),
  tags: z.array(z.string()).max(120).optional(),
  recipeSteps: z.array(z.object({
    text: label.max(4000),
    section: z.string().trim().max(100).nullish(),
    timerSeconds: z.int().positive().max(86400).nullish(),
  })).max(200).optional(),
});

const diaryMeal = portion.partial().extend({
  entryDate: z.iso.date(),
  entryTime,
  mealType: label.optional(),
  mealTypeId: id.nullish(),
  name: label.optional(),
  description: z.string().nullish(),
  notes: z.string().nullish(),
  entryTotalServings: positive.nullish(),
});
const diaryIngredient = portion.extend({
  ...nutrients,
  foodId: id.nullish(),
  variantId: id.nullish(),
  foodName: label.optional(),
  brandName: z.string().nullish(),
  servingSize: positive.optional(),
  servingUnit: label.optional(),
});
const groupedMeal = diaryMeal.extend({
  foods: z.array(diaryIngredient).min(1),
});

const importIdentifier = z.string().min(1).max(300);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const importAmount = positive.max(1e9);
const recipeImport = z.object({ providerId: id, recipeSlug: importIdentifier });
const reviewedImport = recipeImport.extend({ sourceFingerprint: fingerprint });
const importRoot = "/api/v2/recipe-imports";

type Args = Record<string, unknown>;
const asSupplied = (args: Args): Args => args;

function snakeCase(args: Args): Args {
  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => [
      key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
      value,
    ]),
  );
}

// Convert structured rows while preserving arbitrary custom nutrient keys.
function mealBody(args: Args): Args {
  const body = snakeCase(args);
  if (Array.isArray(args.foods)) body.foods = args.foods.map(snakeCase);
  if (Array.isArray(args.recipeSteps)) {
    body.recipe_steps = args.recipeSteps.map(snakeCase);
  }
  return body;
}

export const nutrition = {
  createFood: [
    "POST",
    "/api/foods",
    food.extend({ clientId: id.optional() }),
    snakeCase,
  ],
  listFoods: [
    "GET",
    "/api/foods/foods-paginated",
    z.object({
      searchTerm: z.string().optional(),
      foodFilter: z.enum(["all", "mine", "family", "public", "system"])
        .optional(),
      currentPage: z.int().positive().optional(),
      itemsPerPage: z.int().positive().optional(),
      sortBy: z.string().optional(),
      providerType: z.string().optional(),
    }),
    asSupplied,
  ],
  getFood: ["GET", "/api/foods/:foodId", z.object({ foodId: id })],
  updateFood: [
    "PUT",
    "/api/foods/:id",
    foodDetails.partial().extend({ id }),
    snakeCase,
  ],
  deleteFood: [
    "DELETE",
    "/api/foods/:id",
    byId.extend({
      mode: z.enum(["hide", "delete", "delete_with_history"]).optional(),
      currentClientDate: z.iso.date().optional(),
    }),
    asSupplied,
  ],

  createFoodVariant: [
    "POST",
    "/api/foods/food-variants",
    variant.extend({ foodId: id }),
    snakeCase,
  ],
  listFoodVariants: [
    "GET",
    "/api/foods/food-variants",
    z.object({ foodId: id }),
  ],
  getFoodVariant: ["GET", "/api/foods/food-variants/:id", byId],
  updateFoodVariant: [
    "PUT",
    "/api/foods/food-variants/:id",
    variant.partial().extend({ id, foodId: id }),
    snakeCase,
  ],
  deleteFoodVariant: ["DELETE", "/api/foods/food-variants/:id", byId],

  createMeal: ["POST", "/api/meals", savedMeal, mealBody],
  listMeals: [
    "GET",
    "/api/meals",
    z.object({
      filter: z.enum(["all", "mine", "family", "public", "needs-review"])
        .optional(),
    }),
  ],
  getMeal: ["GET", "/api/meals/:id", byId],
  updateMeal: [
    "PUT",
    "/api/meals/:id",
    savedMeal.partial().extend({ id }),
    mealBody,
  ],
  deleteMeal: ["DELETE", "/api/meals/:id", byId],
  searchRecipes: [
    "GET",
    "/api/meals/search",
    z.object({ searchTerm: label }),
    asSupplied,
  ],

  logMeal: [
    "POST",
    "/api/food-entry-meals",
    diaryMeal.omit({ quantity: true, unit: true }).extend({
      mealId: id,
      servings: positive.default(1),
      userId: id.optional(),
      clientId: id.optional(),
    }),
    ({ mealId, servings, ...args }: Args) => ({
      ...snakeCase(args),
      meal_template_id: mealId,
      quantity: servings,
      unit: "serving",
    }),
  ],
  createGroupedMeal: [
    "POST",
    "/api/food-entry-meals",
    groupedMeal.extend({
      name: label,
      userId: id.optional(),
      clientId: id.optional(),
    }),
    mealBody,
  ],
  listGroupedMeals: [
    "GET",
    "/api/food-entry-meals/by-date/:date",
    z.object({ date: z.iso.date(), userId: id.optional() }),
    asSupplied,
  ],
  getGroupedMeal: ["GET", "/api/food-entry-meals/:id", byId],
  updateGroupedMeal: [
    "PUT",
    "/api/food-entry-meals/:id",
    groupedMeal.partial().extend({
      id,
      mealTemplateId: id.nullish(),
      foods: z.array(diaryIngredient.extend({ foodEntryId: id.nullish() }))
        .optional(),
    }),
    mealBody,
  ],
  deleteGroupedMeal: ["DELETE", "/api/food-entry-meals/:id", byId],
  updateFoodEntry: [
    "PUT",
    "/api/food-entries/:id",
    diaryIngredient.omit({ foodId: true }).partial().extend({
      id,
      cookedQuantity: positive.nullish(),
      entryDate: z.iso.date().optional(),
      entryTime,
      mealType: label.optional(),
      mealTypeId: id.optional(),
      notes: z.string().nullish(),
    }),
    snakeCase,
  ],

  importRecipeFromUrl: [
    "POST",
    `${importRoot}/source`,
    z.object({ url: label.max(2048) }),
    (args: Args): Args => ({ kind: "url", ...args }),
  ],
  importRecipeFromText: [
    "POST",
    `${importRoot}/source`,
    z.object({ text: label.max(20000) }),
    (args: Args): Args => ({ kind: "text", ...args }),
  ],
  importRecipeFromImage: [
    "POST",
    `${importRoot}/source`,
    z.object({
      image: z.string().min(1).max(14_000_000),
      mimeType: z.enum(["image/jpeg", "image/png", "image/webp", "image/heic"]),
    }),
    (args: Args): Args => ({ kind: "image", ...args }),
  ],
  searchProviderRecipes: [
    "GET",
    "/api/v2/foods/search/:providerType",
    z.object({
      providerType: z.enum(["mealie", "tandoor", "norish"]),
      providerId: id,
      query: z.string().optional(),
      page: z.int().positive().optional(),
      pageSize: z.int().min(1).max(100).optional(),
    }),
    asSupplied,
  ],
  previewRecipeImport: [
    "POST",
    `${importRoot}/preview`,
    recipeImport,
    asSupplied,
  ],
  suggestRecipeImport: [
    "POST",
    `${importRoot}/suggest`,
    reviewedImport.extend({
      ingredientIds: z.array(importIdentifier).max(20).optional(),
      confirmedIngredientIds: z.array(importIdentifier).max(100).optional(),
      useAi: z.boolean().optional(),
      serviceConfigId: id.optional(),
    }),
    asSupplied,
  ],
  saveRecipeImport: [
    "POST",
    `${importRoot}/save`,
    reviewedImport.extend({
      name: label.max(255).optional(),
      servings: importAmount.optional(),
      finishedWeightGrams: importAmount.optional(),
      mappings: z.array(z.object({
        ingredientId: importIdentifier,
        foodId: id,
        variantId: id,
        quantity: importAmount,
        unit: label.max(80),
        confirmed: z.literal(true),
      })).min(1).max(100),
    }),
    asSupplied,
  ],
  getRecipeImportSource: [
    "GET",
    `${importRoot}/:mealId/source`,
    z.object({ mealId: id }),
  ],
  previewRecipeNutritionSync: [
    "GET",
    `${importRoot}/:mealId/sync-preview`,
    z.object({ mealId: id }),
  ],
  syncRecipeNutrition: [
    "POST",
    `${importRoot}/:mealId/sync-nutrition`,
    z.object({ mealId: id, confirmationFingerprint: fingerprint.optional() }),
    asSupplied,
  ],
  listRecipeImportMappings: [
    "GET",
    `${importRoot}/:providerId/mappings`,
    z.object({ providerId: id, page: z.int().min(1).max(10000).optional() }),
  ],
  deleteRecipeImportMapping: [
    "DELETE",
    `${importRoot}/:providerId/mappings/:mappingId`,
    z.object({ providerId: id, mappingId: id }),
  ],
} as const;
