---
name: pim-contacts
description: Look up, add, change, and remove the user's contacts over CardDAV with the pim command. Use when the user asks for someone's email address, phone number, or other contact details, or wants a contact added, changed, or removed.
---

# pim contacts

Run `pim contacts --help` for the contacts commands and `pim <command> --help` for their options.

- When several contacts match, ask the user which one they mean instead of choosing.
- `pim contacts get` shows the addresses, birthdays, and notes that a search leaves out.
- Create, change, or delete a contact only when the user asked for it. Others may see a shared address book, so if the user did not name an address book, use the one the user's guide from `pim guide` gives for it, and if it gives none, ask which one from `pim contacts books` to use.
- Before `pim contacts update` or `pim contacts delete`, run `pim contacts get` and pass its `etag` exactly, quotes included. If the command reports a conflict, the contact changed: get it again and check the change still makes sense.
