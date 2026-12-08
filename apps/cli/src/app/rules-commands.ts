import { Effect, Schema, SchemaIssue } from 'effect';
import { MailRule } from '../features/mail/services/infomaniak-filters';
import { MailRules } from '../features/mail/services/mail-rules';
import { defineCommand, flag, UsageError } from '../shared/command-line';
import { readPipedStdin } from '../shared/terminal';
import { type CommandEffect, configuredEmail, json } from './command-support';

const account = flag.text('email', 'Infomaniak account whose rules to use');
const name = flag.text('name', 'Rule name from "pim mail rules list"');

const ruleShape =
  'a JSON object such as {"name": "Google", "enabled": true, "matchAll": false, "conditions": [{"property": "from", "operator": "contains", "value": "google.com"}], "actions": [{"type": "move", "value": "INBOX/Services/Google"}]}';

const formatIssue = SchemaIssue.makeFormatterDefault();

const readRule = Effect.gen(function* () {
  const text = yield* readPipedStdin;
  if (text === undefined || text.trim() === '') {
    return yield* new UsageError({
      message: `pipe the rule on stdin as ${ruleShape}`,
    });
  }
  const parsed = yield* Effect.try({
    try: (): unknown => JSON.parse(text),
    catch: () =>
      new UsageError({
        message: `the rule on stdin is no valid JSON; pipe ${ruleShape}`,
      }),
  });
  return yield* Schema.decodeUnknownEffect(MailRule)(parsed, {
    onExcessProperty: 'error',
  }).pipe(
    Effect.mapError(
      (error) =>
        new UsageError({
          message: `the rule on stdin is invalid:\n${formatIssue(error.issue)}`,
        }),
    ),
  );
});

const list = defineCommand(
  {
    name: 'mail rules list',
    summary: 'List the filter rules of an Infomaniak mailbox',
    description:
      'Print the rules Infomaniak runs on incoming mail, in the order it runs them. Each rule has conditions on the message, such as its sender, and actions, such as moving it to a folder. matchAll says whether a message must match all conditions or any of them.',
    flags: { account },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const email = yield* configuredEmail(values.account);
      const rules = yield* MailRules;
      return json({ account: email, rules: yield* rules.list(email) });
    }),
);

const add = defineCommand(
  {
    name: 'mail rules add',
    summary: 'Add a filter rule to an Infomaniak mailbox',
    description: `Reads the rule from stdin as ${ruleShape}, with the fields that "pim mail rules list" prints. Infomaniak runs it after the other rules. Prints all rules afterwards.`,
    flags: { account },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const rule = yield* readRule;
      const email = yield* configuredEmail(values.account);
      const rules = yield* MailRules;
      return json({ account: email, rules: yield* rules.add(email, rule) });
    }),
);

const update = defineCommand(
  {
    name: 'mail rules update',
    summary: 'Replace a filter rule of an Infomaniak mailbox',
    description:
      'Reads the whole new rule from stdin, as "pim mail rules add" does, and replaces the rule named by --name with it. A different name in the new rule renames it. Prints all rules afterwards.',
    flags: { account, name },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const rule = yield* readRule;
      const email = yield* configuredEmail(values.account);
      const rules = yield* MailRules;
      return json({
        account: email,
        rules: yield* rules.update(email, values.name, rule),
      });
    }),
);

const remove = defineCommand(
  {
    name: 'mail rules delete',
    summary: 'Delete a filter rule of an Infomaniak mailbox',
    description: 'Prints the remaining rules.',
    flags: { account, name },
  },
  (values): CommandEffect =>
    Effect.gen(function* () {
      const email = yield* configuredEmail(values.account);
      const rules = yield* MailRules;
      return json({
        account: email,
        rules: yield* rules.remove(email, values.name),
      });
    }),
);

export const rulesCommands = [list, add, update, remove] as const;
