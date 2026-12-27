import { z } from "npm:zod@4.1.12";

const date = z.iso.date();
const id = z.union([z.string().min(1), z.number().int()]);
const byId = z.object({ id });
const byDate = z.object({ date });
const range = z.object({ startDate: date, endDate: date });
const metric = z.number().nullable().optional();
const category = z.object({
  name: z.string().min(1),
  displayName: z.string().optional(),
  frequency: z.enum(["All", "Daily", "Hourly"]),
  measurementType: z.string().min(1),
  dataType: z.string().optional(),
  isRoutine: z.boolean().optional(),
});
const container = z.object({
  name: z.string().min(1),
  volume: z.number().nonnegative(),
  unit: z.enum(["ml", "oz", "liter"]),
  isPrimary: z.boolean().optional(),
  servingsPerContainer: z.number().int().positive().optional(),
  hydrationFactor: z.number().min(0).max(2).optional(),
  linkedFoodId: z.string().nullable().optional(),
  linkedVariantId: z.string().nullable().optional(),
  linkedQuantity: z.number().positive().optional(),
});
const sleep = z.object({
  bedtime: z.string(),
  wakeTime: z.string(),
  durationInSeconds: z.number().int().positive(),
  recordTimezone: z.string().optional(),
  recordUtcOffsetMinutes: z.number().int().optional(),
  stageEvents: z.array(z.record(z.string(), z.unknown())).optional(),
});
const mood = z.object({
  moodValue: z.number().int().min(10).max(100),
  notes: z.string().optional(),
  moodTags: z.array(z.string()).optional(),
});
const water = "/api/v2/measurements/water-intake";
const measurements = "/api/measurements";
const dose = z.object({
  status: z.enum(["taken", "skipped", "snoozed", "prn_taken"]).optional(),
  takenAt: z.string().nullish(),
  entryDate: date.optional(),
  notes: z.string().nullish(),
});
export const wellness = {
  logMedication: [
    "POST",
    "/api/v2/medications/entries",
    dose.extend({
      medicationId: z.uuid(),
      scheduleId: z.uuid().optional(),
      scheduledFor: z.string().optional(),
      clientId: z.uuid().optional(),
    }),
  ],
  listMedicationEntries: [
    "GET",
    "/api/v2/medications/entries",
    z.object({
      fromDate: date.optional(),
      toDate: date.optional(),
      medicationId: z.uuid().optional(),
    }),
    (args: Record<string, unknown>) => args,
  ],
  updateMedicationEntry: [
    "PUT",
    "/api/v2/medications/entries/:id",
    dose.extend({ id }),
  ],
  deleteMedicationEntry: ["DELETE", "/api/v2/medications/entries/:id", byId],
  getCheckIn: ["GET", measurements + "/check-in/:date", byDate],
  getLatestCheckIn: [
    "GET",
    measurements + "/check-in/latest-on-or-before-date",
    byDate,
  ],
  listCheckIns: [
    "GET",
    measurements + "/check-in-measurements-range/:startDate/:endDate",
    range,
  ],
  updateCheckIn: [
    "PUT",
    measurements + "/check-in/:id",
    z.object({
      id,
      entryDate: date.optional(),
      weight: metric,
      neck: metric,
      waist: metric,
      hips: metric,
      height: metric,
      steps: metric,
      bodyFatPercentage: metric,
      muscleMassKg: metric,
      boneMassKg: metric,
      bodyWaterPercentage: metric,
      bmr: metric,
      restingHeartRate: metric,
    }),
  ],
  deleteCheckIn: ["DELETE", measurements + "/check-in/:id", byId],
  listCheckInPhotos: ["GET", measurements + "/check-in-photos", z.object({})],
  deleteCheckInPhoto: [
    "DELETE",
    measurements + "/check-in-photos/photo/:id",
    byId,
  ],
  listMeasurementCategories: [
    "GET",
    measurements + "/custom-categories",
    z.object({}),
  ],
  createMeasurementCategory: [
    "POST",
    measurements + "/custom-categories",
    category,
  ],
  updateMeasurementCategory: [
    "PUT",
    measurements + "/custom-categories/:id",
    category.partial().extend({ id }),
  ],
  deleteMeasurementCategory: [
    "DELETE",
    measurements + "/custom-categories/:id",
    byId,
  ],
  logMeasurement: [
    "POST",
    measurements + "/custom-entries",
    z.object({
      categoryId: z.string().min(1),
      entryDate: date,
      value: z.union([z.number(), z.string(), z.boolean()]),
      entryHour: z.number().int().min(0).max(23).optional(),
      entryTimestamp: z.string().optional(),
      notes: z.string().optional(),
      source: z.string().optional(),
    }),
  ],
  getMeasurements: ["GET", measurements + "/custom-entries/:date", byDate],
  listMeasurements: [
    "GET",
    measurements + "/custom-measurements-range/:categoryId/:startDate/:endDate",
    range.extend({ categoryId: id }),
  ],
  deleteMeasurement: ["DELETE", measurements + "/custom-entries/:id", byId],
  logRoutine: [
    "PUT",
    measurements + "/routines/:id/log",
    z.object({ id: z.uuid(), date, done: z.boolean() }),
  ],
  listRoutines: ["GET", measurements + "/routines", byDate],
  getWaterEntry: ["GET", water + "/entry/:id", byId],
  listWaterLog: ["GET", water + "/:date/log", byDate],
  updateWaterEntry: [
    "PUT",
    water + "/:id",
    z.object({
      id,
      waterMl: z.number().nonnegative(),
      entryDate: date.optional(),
    }),
  ],
  deleteWaterEntry: ["DELETE", water + "/:id", byId],
  updateWaterLogTime: [
    "PATCH",
    water + "/log/:id",
    z.object({ id, loggedAt: z.iso.datetime() }),
    (args: Record<string, unknown>) => args,
  ],
  deleteWaterLog: ["DELETE", water + "/log/:id", byId],
  logDrinks: [
    "POST",
    water,
    z.object({
      entryDate: date,
      changeDrinks: z.number().int().min(-100).max(100),
      containerId: z.number().int().optional(),
      clientId: z.uuid().optional(),
    }),
  ],
  listWaterContainers: ["GET", "/api/water-containers", z.object({})],
  createWaterContainer: ["POST", "/api/water-containers", container],
  updateWaterContainer: [
    "PUT",
    "/api/water-containers/:id",
    container.partial().extend({ id }),
  ],
  deleteWaterContainer: ["DELETE", "/api/water-containers/:id", byId],
  listSleep: [
    "GET",
    "/api/sleep",
    range,
    (args: Record<string, unknown>) => args,
  ],
  logSleep: [
    "POST",
    "/api/sleep/manual_entry",
    sleep.extend({ entryDate: date }),
  ],
  updateSleep: ["PUT", "/api/sleep/:id", sleep.extend({ id })],
  deleteSleep: ["DELETE", "/api/sleep/:id", byId],
  logMood: ["POST", "/api/mood", mood.extend({ entryDate: date })],
  updateMood: ["PUT", "/api/mood/:id", mood.extend({ id })],
  deleteMood: ["DELETE", "/api/mood/:id", byId],
  getMood: ["GET", "/api/mood/date/:entryDate", z.object({ entryDate: date })],
  startFast: [
    "POST",
    "/api/fasting/start",
    z.object({
      startTime: z.string(),
      targetEndTime: z.string(),
      fastingType: z.string(),
      clientId: z.uuid().optional(),
    }),
  ],
  endFast: ["POST", "/api/fasting/end", z.object({ id, endTime: z.string() })],
  getCurrentFast: ["GET", "/api/fasting/current", z.object({})],
  deleteFast: ["DELETE", "/api/fasting/:id", byId],
} as const;
