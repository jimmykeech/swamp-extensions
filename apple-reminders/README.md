# @jamesakeech/apple-reminders

Read and change Apple Reminders on the Mac where Swamp is running. The behavior talks to EventKit through `osascript`, so it sees the same lists and reminders as the Reminders app, including reminders that sync through iCloud to that Mac.

There is no Reminders cloud API. A Swamp process on another machine cannot see these reminders. The first run may ask macOS for permission: allow `osascript` under System Settings → Privacy & Security → Reminders.

Each reminder is stored under `reminder-<id>` and each list under `list-<id>`. Later runs update those same records. `sync` and `reminders` also drop records for reminders that are no longer in the result, so a completed reminder disappears from an open-only read.

## Install

From this repo the extension loads as a local source:

```sh
swamp extension source add apple-reminders
swamp behavior create @jamesakeech/apple-reminders apple-reminders
```

`defaultList` is optional. `create` uses it when `list` is omitted; otherwise new reminders go to the Mac's default Reminders list. `reminders` and `sync` read every list unless you pass `list`. Pin the list new reminders land in:

```sh
swamp behavior create @jamesakeech/apple-reminders apple-reminders \
  --global-arg defaultList=Reminders
```

## Read

`lists` records every reminder list. `reminders` records reminders, open ones unless you pass `includeCompleted`. `sync` records both in one pass.

```sh
swamp behavior run apple-reminders lists --json
swamp behavior run apple-reminders reminders --json
swamp behavior run apple-reminders reminders --input list=Reminders --input includeCompleted=true --json
swamp behavior run apple-reminders get --input id=REMINDER_ID --json
```

## Change

`create` adds a reminder. A due date is `YYYY-MM-DD` for an all-day deadline, or an ISO-8601 date-time when it has a time. `remindAt` is the notification time, separate from the due date. Priority is `none`, `low`, `medium`, or `high`.

```sh
swamp behavior run apple-reminders create \
  --input name="Buy milk" \
  --input list=Reminders \
  --input dueDate=2026-12-20 \
  --input priority=low \
  --json

swamp behavior run apple-reminders complete --input id=REMINDER_ID --json
swamp behavior run apple-reminders update --input id=REMINDER_ID --input name="Buy oat milk" --json
swamp behavior run apple-reminders delete --input id=REMINDER_ID --json
```

On `update`, an empty `dueDate`, `remindAt`, or `body` clears that field. Reminder ids from AppleScript (`x-apple-reminder://UUID`) are accepted as well as the bare UUID.
