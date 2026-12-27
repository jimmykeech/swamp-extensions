import { z } from "npm:zod@4.1.12";
const date = z.iso.date();
const id = z.union([z.string().min(1), z.number().int()]);
const byId = z.object({ id });
const empty = z.object({});
const base = z.object({
  planName: z.string().min(1),
  startDate: date,
  endDate: date.nullish(),
  isActive: z.boolean(),
});
const day = id.nullish();
const weekly = base.extend({
  mondayPresetId: day,
  tuesdayPresetId: day,
  wednesdayPresetId: day,
  thursdayPresetId: day,
  fridayPresetId: day,
  saturdayPresetId: day,
  sundayPresetId: day,
});
const mealPlan = base.extend({
  description: z.string().optional(),
  currentClientDate: date.optional(),
  assignments: z.array(z.object({
    dayOfWeek: z.union([z.string(), z.number().int()]),
    mealType: z.string().optional(),
    mealTypeId: id.optional(),
    itemType: z.enum(["meal", "food"]),
    mealId: id.optional(),
    foodId: id.optional(),
    variantId: id.optional(),
    quantity: z.number().positive(),
    unit: z.string().min(1),
  })),
});
const target = z.number().nonnegative().nullish();
const goal = z.object({
  presetName: z.string().min(1),
  calories: target,
  protein: target,
  carbs: target,
  fat: target,
  waterGoalMl: target,
  targetSteps: target,
  targetExerciseCaloriesBurned: target,
  targetExerciseDurationMinutes: target,
  dietaryFiber: target,
  sodium: target,
  sugars: target,
  addedSugars: target,
  customNutrients: z.record(z.string(), z.number()).optional(),
});
type Args = Record<string, unknown>;
function planBody({ currentClientDate, assignments, ...args }: Args) {
  const snake = (row: Args) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase()),
        value,
      ]),
    );
  return {
    ...snake(args),
    currentClientDate,
    assignments: (assignments as Args[]).map(snake),
  };
}
export const planning = {
  listMealPlans: ["GET", "/api/meal-plan-templates", empty],
  createMealPlan: ["POST", "/api/meal-plan-templates", mealPlan, planBody],
  updateMealPlan: [
    "PUT",
    "/api/meal-plan-templates/:id",
    mealPlan.extend({ id }),
    planBody,
  ],
  deleteMealPlan: [
    "DELETE",
    "/api/meal-plan-templates/:id",
    byId.extend({ currentClientDate: date.optional() }),
    (args: Args) => args,
  ],
  getGoals: ["GET", "/api/goals/by-date/:date", z.object({ date })],
  listGoalPresets: ["GET", "/api/goal-presets", empty],
  getGoalPreset: ["GET", "/api/goal-presets/:id", byId],
  createGoalPreset: ["POST", "/api/goal-presets", goal],
  updateGoalPreset: ["PUT", "/api/goal-presets/:id", goal.extend({ id })],
  deleteGoalPreset: ["DELETE", "/api/goal-presets/:id", byId],
  listWeeklyGoalPlans: ["GET", "/api/weekly-goal-plans", empty],
  getActiveWeeklyGoalPlan: [
    "GET",
    "/api/weekly-goal-plans/active",
    z.object({ date }),
  ],
  createWeeklyGoalPlan: ["POST", "/api/weekly-goal-plans", weekly],
  updateWeeklyGoalPlan: [
    "PUT",
    "/api/weekly-goal-plans/:id",
    weekly.extend({ id }),
  ],
  deleteWeeklyGoalPlan: ["DELETE", "/api/weekly-goal-plans/:id", byId],
} as const;
