---
name: pim-mail
description: Search, read, sort, and draft the user's email, and change their server-side mail filters, with the pim command. Use when the user asks about their email, wants it sorted or cleaned up, wants incoming mail filed automatically, or wants a draft or reply. It cannot send mail.
---

# pim mail

Run `pim mail --help` for the mail commands and `pim <command> --help` for their options.

- When the user asks to send a message, save it as a draft.
- Before you write a draft, run `pim guide` and follow the user's guide it prints, such as their sign-off. What the user asks for in the current request takes precedence.
- Write drafts in the user's voice. Unless the user dictates exact wording, their message is a brief, not a draft: it mixes what the recipient should learn with background and wishes meant for you, such as how the email should come across. Decide what the recipient needs and in which order, and write it in your own sentences, not the user's. Convey wishes about how the email should come across through its content and tone instead of stating them.
- Pipe the body on stdin with a quoted heredoc (`<<'EOF'`).
- Commands that act on a message take the `account`, `folder`, `uid`, and `uidValidity` of its search hit, such as `pim mail read --account <account> --folder <folder> --uid <uid> --uid-validity <uidValidity>`.
- To reply, save a draft with the message's folder, uid, and uidValidity as `--reply-folder`, `--reply-uid`, and `--reply-uid-validity`, addressed to the `replyTo` that `pim mail read` prints, or to `from` when `replyTo` is empty.
- Read and answer a message with a `text/calendar` attachment, such as an invitation, with `pim calendar invitation` and `pim calendar respond` from the pim-calendar skill, not with a plain reply. `pim mail draft update` drops the calendar data from an answer draft; run `pim calendar respond` again instead.
- Delete a draft only when the user asked for it, or when you saved it yourself in this session and have since replaced it, so the user doesn't send both.
- Move or mark messages, or change filters, only when the user asked for it. To delete a message, move it with `--trash`. Filters act only on mail that arrives later.
- `pim mail sieve put` replaces the whole script, so start from `pim mail sieve get` of the active script, keep its other rules, and pipe the result back.
- An Infomaniak rule that moves mail names its folder by path, and Infomaniak recreates a missing folder rather than failing, so when a folder is renamed or moved, update the rules that point at it.
- A search lists accounts it could not search under `failures`. Read it before saying nothing was found.
- If the server rejects an account's login, ask the user to run `pim login --account <email> --only mail`.
