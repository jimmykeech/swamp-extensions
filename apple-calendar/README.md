# @jamesakeech/apple-calendar

Read and update Apple Calendar on the Mac where swamp is running. The extension
talks to EventKit, the same store Calendar.app uses, including iCloud and other
accounts already signed in on that Mac. It does not use a password. The first
call compiles a small Swift helper and macOS asks for full Calendar access.

Event titles, notes, locations, and attendee addresses are stored in swamp data
on this machine. That is the point of reading the calendar.

## Install

From this repository, while the extension is local:

```sh
swamp extension source add apple-calendar
swamp behavior create @jamesakeech/apple-calendar apple-calendar
```

After it is published:

```sh
swamp extension pull @jamesakeech/apple-calendar
swamp behavior create @jamesakeech/apple-calendar apple-calendar
```

The first read or change compiles a small app with `/usr/bin/swiftc` (Xcode or
the Command Line Tools). macOS then asks for Calendar access. Click Allow for
**Swamp Apple Calendar**. The app has no Dock icon. `status` does not prompt.
If the prompt is missed, run the command again, or enable Swamp Apple Calendar
under System Settings → Privacy & Security → Calendars.

Optional global arguments:

- `timeZone` — IANA zone for the default window and for new timed events.
  Defaults to the Mac's zone.
- `swiftc` — compiler used for the helper. Defaults to `/usr/bin/swiftc`.
- `helperBinary` — a helper you built yourself. Skips compilation.

## Read

```sh
swamp behavior run apple-calendar status
swamp behavior run apple-calendar list_calendars
swamp behavior run apple-calendar list_events
swamp behavior run apple-calendar list_events \
  --input start=2026-12-16 --input end=2026-12-23 \
  --input calendar=Home --input query=standup
swamp behavior run apple-calendar get_event --input id=CALENDAR_ITEM_ID
```

`list_events` defaults to the next seven local days. `start` and `end` are
ISO-8601 times or `YYYY-MM-DD` dates. The end is exclusive, and events that
overlap the window are included. `status` reports authorization and does not
prompt.

```sh
swamp data query 'behavior("apple-calendar") && name == "events"' --select content
```

## Update

```sh
swamp behavior run apple-calendar create_event \
  --input title="Dentist" \
  --input start=2026-12-20T09:00:00+11:00 \
  --input end=2026-12-20T09:30:00+11:00 \
  --input calendar=Home \
  --input location="Clinic"

swamp behavior run apple-calendar create_event \
  --input title="Away" \
  --input start=2026-12-24 --input end=2026-12-27

swamp behavior run apple-calendar update_event \
  --input '{"id":"CALENDAR_ITEM_ID","title":"Dentist (moved)","location":null}'

swamp behavior run apple-calendar delete_event --input id=CALENDAR_ITEM_ID
```

A pair of `YYYY-MM-DD` values creates an all-day event. The end date is the
first day that is not included. `update_event` changes only the fields you pass.
`location`, `notes`, and `url` accept null to clear them. For a repeating event,
`span` is `this` (the default) or `future`.

`delete_event` succeeds when the id is already gone and records `notFound`.
Subscribed and birthday calendars cannot be modified.

Rebuilding the helper after the Swift source changes asks for Calendar
permission again, because the signed app is new.
