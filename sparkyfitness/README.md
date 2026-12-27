# @jamesakeech/sparkyfitness

Manage a self-hosted [SparkyFitness v1.14.1](https://github.com/CodeWithCJ/SparkyFitness/tree/v1.14.1)
server through Swamp. The behavior provides 125 methods with domain-specific
arguments and 886 methods mapped to server routes. The two sets overlap.

## Installation

```sh
swamp extension pull @jamesakeech/sparkyfitness
```

Create an API key for the SparkyFitness account, then store it before running a
method that writes. Point `baseUrl` at the server origin, such as
`https://sparkyfitness.example.com`.

```sh
swamp vault put default sparkyfitness-api-key
swamp behavior create @jamesakeech/sparkyfitness sparkyfitness \
  --global-arg baseUrl=https://sparkyfitness.example.com \
  --global-arg 'apiKey=${{ vault.get("default", "sparkyfitness-api-key") }}'
```

## Log food and recipes

Use the food ID and variant ID from the same search result. The variant
supplies the serving size and nutrition values. **The variant ID is now
required** because the server requires it to log individual foods. If search
returns no variant, use `listFoodVariants` with `foodId`. Use the variant's
unit. For example, enter 80 for 80 g of a food defined per 40 g.

```sh
swamp behavior run sparkyfitness searchFoods --input query=oats --json
swamp behavior run sparkyfitness logFood \
  --input foodId="$FOOD_ID" \
  --input variantId="$VARIANT_ID" \
  --input entryDate=2026-12-08 \
  --input mealType=breakfast \
  --input quantity=80 \
  --input unit=g
swamp behavior run sparkyfitness getDiary --input date=2026-12-08 --json
```

SparkyFitness stores recipes as meals. Use `createMeal` to save ingredients
and recipe steps. Use `logMeal` to add servings to the diary. The extension
sends meal model version 2 so servings scale against the whole recipe.

```sh
swamp behavior run sparkyfitness searchRecipes --input searchTerm=porridge --json
swamp behavior run sparkyfitness logMeal --input mealId="$MEAL_ID" \
  --input servings=2 --input entryDate=2026-12-28 --input mealType=breakfast
swamp behavior run sparkyfitness updateFoodEntry --input id="$ENTRY_ID" --input quantity=90 --input unit=g
```

Use `importRecipeFromUrl`, `importRecipeFromText` or `importRecipeFromImage`
to prepare a draft. Review the ingredients before saving. For connected
providers, use `searchProviderRecipes`, `previewRecipeImport`,
`suggestRecipeImport` and `saveRecipeImport`.

## Log measurements and training

```sh
swamp behavior run sparkyfitness logCheckIn --input entryDate=2026-12-28 \
  --input weight=85.4 --input muscleMassKg=38.5 --input bodyFatPercentage=18.2
swamp behavior run sparkyfitness listCheckIns --input startDate=2026-12-01 --input endDate=2026-12-28
swamp behavior run sparkyfitness logMeasurement --input categoryId="$CATEGORY_ID" \
  --input entryDate=2026-12-28 --input value=42
swamp behavior run sparkyfitness logWater --input entryDate=2026-12-28 --input waterMl=350
swamp behavior run sparkyfitness searchExercises --input query=squat --json
swamp behavior run sparkyfitness logExercise --input exerciseId="$EXERCISE_ID" \
  --input entryDate=2026-12-28 --input 'sets:json=[{"reps":8,"weight":60}]'
swamp behavior run sparkyfitness createWorkoutSession --input workoutPresetId=2 --input entryDate=2026-12-28
```

Omit unchanged check-in fields. Use a JSON null to clear a measurement.
Exercise set duration is in seconds. Water is in millilitres. For safe
retries, supply the same UUID as `clientId` for the same `logFood`, `logMeal`,
`logExercise` or `logWater` operation. Use a new UUID for each new entry.

## Find and run other operations

Inspect the schema of any method before running it.

```sh
swamp behavior type describe @jamesakeech/sparkyfitness --json |
  jq '.methods[] | select(.name == "createMeal")'
swamp behavior type describe @jamesakeech/sparkyfitness --json |
  jq -r '.methods[] | select(.description | contains("/api/v2/symptoms")) | [.name, .description] | @tsv'
```

The [route catalog](routes.ts) lists the method, HTTP verb and path.
Pass each path parameter as a separate input. Use the server's original
field names inside `query` and `body`. Swamp validates the path inputs and
request structure. SparkyFitness validates endpoint-specific JSON.
For multipart requests, pass `files` as an array of objects with `field`,
`filename`, `contentType` and `base64`. Set `field` to `photo` for a check-in
photo. Use `--input-file` for large payloads.

```sh
swamp behavior run sparkyfitness apiGetV2MedicationsEntries \
  --input 'query:json={"fromDate":"2026-12-01","toDate":"2026-12-28"}'
swamp behavior run sparkyfitness apiPatchV2MeasurementsWaterIntakeLogById \
  --input id="$LOG_ID" --input 'body:json={"loggedAt":"2026-12-28T04:00:00Z"}'
```

The API key determines access. Some routes require an administrator or an
interactive session. Redirects are disabled. Browser sign-in, streaming,
and dynamically registered Better Auth handlers are outside the CRUD catalog.
Use a vault for secrets. Avoid putting credentials in literal request inputs.

## Stored data

`getDiary` writes a dated summary and individual food, exercise, water and
check-in resources. Search writes one resource per match. New methods store
the response in `apiRecord.data`, one resource per top-level array element.
Nested envelopes stay intact. File responses contain a content type and
base64 data. Configuration and identity routes marked private use
`privateApiRecord` with sensitive output. Other health data and photos are
stored in the Swamp repository. Restrict access accordingly.

Run `getDiary` again after edits to refresh the summary. Reading a date does
not prune earlier snapshots of deleted entries.

```sh
swamp data query 'behavior("sparkyfitness") && specName == "foodEntry" && attributes.entryDate == "2026-12-08"'
```

## Check coverage after a server upgrade

Run these commands from the extension directory against a local server
source checkout. Inspect the diff for changed paths and check the upstream
request schemas for changed fields. The generator reads Express registrations
and known aliases. Review new mount patterns separately.

```sh
deno run --allow-read generate_routes.ts /path/to/SparkyFitnessServer | diff - routes.ts
deno test --frozen sparkyfitness_test.ts api_test.ts
```
