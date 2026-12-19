---
name: pim-calendar
description: Read and change the user's calendars over CalDAV and in Outlook, and put invitations they received into the calendar or answer them, with the pim command. Use when the user asks about their schedule, appointments, or free time, wants an event or Teams meeting added, moved, or removed, wants people invited, wants an invitation, update, or cancellation they received in their calendar, or wants an invitation accepted or declined.
---

# pim calendar

Run `pim calendar --help` for the calendar commands and `pim <command> --help` for their options.

- To answer "am I free on Friday?", pass that date as both `--from` and `--to` to `pim calendar events`. Read `failures` before saying a day is free: a calendar that failed may hold events.
- Before you suggest a time for a meeting or call, or create an event with attendees, run `pim guide` and follow the user's guide it prints, such as when they are free for calls. What the user asks for in the current request takes precedence.
- Create, change, or delete an event only when the user asked for it. Others may see a shared calendar, so if the user did not name a calendar, use the one the user's guide from `pim guide` gives for it, and if it gives none, ask which one from `pim calendar list` to use.
- Pass `--teams` only when the user asked for a Teams meeting.
- Before `pim calendar update` or `pim calendar delete`, run `pim calendar get` and pass its `etag` exactly, quotes included. If the command reports a conflict, the event changed: get it again and check the change still makes sense.
- Pass `--series` only when the user wants every occurrence of a recurring event changed, deleted, or answered.
- When you recreate an event, for example to move it to another calendar, pass each reminder's `when` from `pim calendar get` as `--reminder` to `create`, or the reminders are lost.
- `--notify-attendees` lets the calendar server email invitations, updates, or cancellations. Pass it only when the user asked to invite, update, or cancel, and after confirming the exact attendee addresses with them, including those an occurrence lists under `recurrence.changed`.
- After a write with `--notify-attendees`, check each attendee's `scheduleStatus`: 1.0 means pending, 1.1 sent, 1.2 delivered; 3.x and 5.x mean the server did not send it. Without a status, delivery is unknown, as some servers report none for a new event; do not repeat the write.
- An invitation the user received is an email with a `text/calendar` attachment that `pim mail search` finds. `pim calendar invitation` shows it with the user's answer, and `pim calendar import` puts it into the calendar without answering it. Run `pim calendar respond` only when the user asked to accept, tentatively accept, or decline it, and pass `--notify-organizer` only then. If it prints `"reply": "draft"`, tell the user the answer is a draft they send themselves. If it prints `"reply": "server"`, check `event.organizer.scheduleStatus` as above.
