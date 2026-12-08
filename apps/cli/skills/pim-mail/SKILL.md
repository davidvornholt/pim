---
name: pim-mail
description: Search, read, move, mark, and draft email and manage server-side mail filters (Sieve scripts and Infomaniak rules) in the user's IMAP accounts with the pim command. Use when the user asks about their email, wants it sorted or cleaned up, wants incoming mail filed automatically, or wants a draft or reply. It cannot send mail.
---

# pim mail

Run `pim mail --help` for the mail commands and `pim <command> --help` for options, such as `pim mail draft save --help`. Output is JSON on stdout. Errors are JSON on stderr and exit 1, or 2 for invalid arguments.

- When the user asks to send a message, save it as a draft.
- Before you write a draft, run `pim guide` and follow the user's guide it prints, such as their sign-off. What the user asks for in the current request takes precedence.
- Write drafts in the user's voice. Unless the user dictates exact wording, their message is a brief, not a draft: it mixes what the recipient should learn with background and wishes meant for you, such as how the email should come across. Decide what the recipient needs and in which order, and write it in your own sentences, not the user's. Convey wishes about how the email should come across through its content and tone instead of stating them.
- Pipe the body on stdin with a quoted heredoc (`<<'EOF'`).
- Keep the `account`, `folder`, `uid`, and `uidValidity` values that commands print; later commands need them, such as `pim mail read --account <account> --folder <folder> --uid <uid> --uid-validity <uidValidity>`. `pim mail draft update` prints a new uid. If a command says the folder was reindexed, search again and use the fresh hit.
- To reply, use the message's account and pass its folder, uid, and uidValidity as `--reply-folder`, `--reply-uid`, and `--reply-uid-validity`. This quotes and threads the message. Set the subject yourself. Address it with `--to` to the `replyTo` that `pim mail read` prints for the message, or to its `from` when `replyTo` is empty.
- A message with a `text/calendar` attachment carries calendar data, such as an invitation. Read and answer it with `pim calendar invitation` and `pim calendar respond` from the pim-calendar skill, not with a plain reply. `pim mail draft update` drops the calendar data from an answer draft; run `pim calendar respond` again instead.
- Delete a draft only when the user asked for it, or when you saved it yourself in this session and have since replaced it with a new draft, so the user doesn't send both.
- Move or mark messages only when the user asked for it. To delete a message, move it with `--trash`.
- Change filters only when the user asked for it. Filters act only on mail that arrives later.
- `pim mail sieve put` replaces the whole script, so start from `pim mail sieve get` of the active script, keep its other rules, and pipe the result back.
- Some Infomaniak mailboxes filter with rules instead of a Sieve script; `pim mail sieve` then tells you to use `pim mail rules`. A rule that moves mail names its folder by path, and Infomaniak recreates a missing folder rather than failing, so when a folder is renamed or moved, update the rules that point at it. If an Infomaniak account has no API token, ask the user to run `pim login --account <email> --only infomaniak`.
- A search lists accounts it could not search under `failures`. Read it before saying nothing was found.
- If an account has no working login, ask the user to run `pim login`.
