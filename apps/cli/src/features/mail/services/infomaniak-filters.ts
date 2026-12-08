import { Effect, Schema } from 'effect';
import { InfomaniakError } from '../errors/errors';
import type { SavedSieveScript, SieveScript } from '../schemas/mail';
import type { InfomaniakClient, InfomaniakRequest } from './infomaniak-client';

// An Infomaniak mailbox filters incoming mail either with rules, which the
// webmail edits under Settings → Filters and rules, or with Sieve scripts.
// use_scripts says which of them runs. Free mailboxes may not use scripts.

const Condition = Schema.Struct({
  property: Schema.String,
  operator: Schema.String,
  value: Schema.String,
});

// The value is the folder path of move and copy, the address of forward,
// and null for actions such as stop. Infomaniak documents list values too,
// so pim passes them through rather than failing on every rule.
const Action = Schema.Struct({
  type: Schema.String,
  value: Schema.optionalKey(
    Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Schema.Unknown)])),
  ),
});

// A rule as pim prints it and reads it on stdin.
export const MailRule = Schema.Struct({
  name: Schema.NonEmptyString,
  enabled: Schema.Boolean,
  // Whether a message must match all conditions, or else any of them.
  matchAll: Schema.Boolean,
  conditions: Schema.Array(Condition),
  actions: Schema.Array(Action),
});
export type MailRule = typeof MailRule.Type;

const ruleKeys = { enabled: 'is_enabled', matchAll: 'has_all_of' } as const;

// The same rule as Infomaniak's API names its fields.
const ApiRule = MailRule.pipe(Schema.encodeKeys(ruleKeys));

// A changed rule, which the API finds by its old name.
const ApiRuleChange = Schema.Struct({
  oldName: Schema.String,
  ...MailRule.fields,
}).pipe(Schema.encodeKeys({ ...ruleKeys, oldName: 'old_name' }));

const Script = Schema.Struct({
  name: Schema.String,
  enabled: Schema.Boolean,
  content: Schema.String,
});

const ApiScript = Script.pipe(Schema.encodeKeys({ enabled: 'is_enabled' }));

const ApiScriptChange = Schema.Struct({
  oldName: Schema.String,
  ...Script.fields,
}).pipe(Schema.encodeKeys({ enabled: 'is_enabled', oldName: 'old_name' }));

const Filters = Schema.Struct({
  useScripts: Schema.Boolean,
  filters: Schema.Array(ApiRule),
  scripts: Schema.Array(ApiScript),
}).pipe(Schema.encodeKeys({ useScripts: 'use_scripts' }));
type Filters = typeof Filters.Type;

const failure = (message: string) => new InfomaniakError({ message });

const readFilters = (
  client: InfomaniakClient,
): Effect.Effect<Filters, InfomaniakError> =>
  client
    .mailbox({ method: 'GET', path: '/auth/filters' })
    .pipe(
      Effect.flatMap((data) =>
        Schema.decodeUnknownEffect(Filters)(data).pipe(
          Effect.mapError(() =>
            failure(
              `The Infomaniak API sent unexpected filters for ${client.account}`,
            ),
          ),
        ),
      ),
    );

const send = (
  client: InfomaniakClient,
  method: 'POST' | 'PATCH' | 'DELETE',
  path: string,
  change: Pick<InfomaniakRequest, 'body' | 'query'>,
) => client.mailbox({ method, path, ...change }).pipe(Effect.asVoid);

// Rules run only while the mailbox does not use scripts.
const ruleMode = (
  client: InfomaniakClient,
): Effect.Effect<Filters, InfomaniakError> =>
  readFilters(client).pipe(
    Effect.filterOrFail(
      (filters) => !filters.useScripts,
      () =>
        failure(
          `${client.account} filters mail with Sieve scripts, not with rules. Use "pim mail sieve" instead`,
        ),
    ),
  );

const scriptMode = (
  client: InfomaniakClient,
): Effect.Effect<Filters, InfomaniakError> =>
  readFilters(client).pipe(
    Effect.filterOrFail(
      (filters) => filters.useScripts,
      () =>
        failure(
          `${client.account} filters mail with Infomaniak's rules, not with Sieve scripts. Use "pim mail rules" instead`,
        ),
    ),
  );

const ruleNames = (filters: Filters) =>
  filters.filters.map(({ name }) => JSON.stringify(name)).join(', ') || 'none';

const requireRule = (
  client: InfomaniakClient,
  filters: Filters,
  name: string,
) =>
  filters.filters.some((rule) => rule.name === name)
    ? Effect.void
    : Effect.fail(
        failure(
          `${client.account} has no rule named ${JSON.stringify(name)}. Its rules: ${ruleNames(filters)}`,
        ),
      );

// Infomaniak names rules by their name, so two may not share one.
const requireFreeName = (
  client: InfomaniakClient,
  filters: Filters,
  name: string,
) =>
  filters.filters.some((rule) => rule.name === name)
    ? Effect.fail(
        failure(
          `${client.account} already has a rule named ${JSON.stringify(name)}`,
        ),
      )
    : Effect.void;

export const listRules = (
  client: InfomaniakClient,
): Effect.Effect<ReadonlyArray<MailRule>, InfomaniakError> =>
  ruleMode(client).pipe(Effect.map((filters) => filters.filters));

// Infomaniak adds a new rule after the others.
export const addRule = (
  client: InfomaniakClient,
  rule: MailRule,
): Effect.Effect<ReadonlyArray<MailRule>, InfomaniakError> =>
  Effect.gen(function* () {
    const filters = yield* ruleMode(client);
    yield* requireFreeName(client, filters, rule.name);
    yield* send(client, 'POST', '/auth/filters', {
      body: Schema.encodeSync(ApiRule)(rule),
    });
    return yield* listRules(client);
  });

// Replaces the rule named `name` with `rule`, which may rename it.
export const updateRule = (
  client: InfomaniakClient,
  name: string,
  rule: MailRule,
): Effect.Effect<ReadonlyArray<MailRule>, InfomaniakError> =>
  Effect.gen(function* () {
    const filters = yield* ruleMode(client);
    yield* requireRule(client, filters, name);
    if (rule.name !== name) {
      yield* requireFreeName(client, filters, rule.name);
    }
    yield* send(client, 'PATCH', '/auth/filters', {
      body: Schema.encodeSync(ApiRuleChange)({ oldName: name, ...rule }),
    });
    return yield* listRules(client);
  });

export const deleteRule = (
  client: InfomaniakClient,
  name: string,
): Effect.Effect<ReadonlyArray<MailRule>, InfomaniakError> =>
  Effect.gen(function* () {
    const filters = yield* ruleMode(client);
    yield* requireRule(client, filters, name);
    yield* send(client, 'DELETE', '/auth/filters', { query: [['name', name]] });
    return yield* listRules(client);
  });

export const listScripts = (
  client: InfomaniakClient,
): Effect.Effect<ReadonlyArray<SieveScript>, InfomaniakError> =>
  scriptMode(client).pipe(
    Effect.map((filters) =>
      filters.scripts.map(({ name, enabled }) => ({ name, active: enabled })),
    ),
  );

export const getScript = (
  client: InfomaniakClient,
  name: string,
): Effect.Effect<string, InfomaniakError> =>
  scriptMode(client).pipe(
    Effect.flatMap((filters) => {
      const script = filters.scripts.find((found) => found.name === name);
      return script === undefined
        ? Effect.fail(
            failure(
              `${client.account} has no Sieve script named ${JSON.stringify(name)}`,
            ),
          )
        : Effect.succeed(script.content);
    }),
  );

// Replaces the script of that name or creates it. A script keeps whether it
// is active unless `activate` turns it on.
export const putScript = (
  client: InfomaniakClient,
  name: string,
  content: string,
  activate: boolean,
): Effect.Effect<SavedSieveScript, InfomaniakError> =>
  Effect.gen(function* () {
    const filters = yield* scriptMode(client);
    const existing = filters.scripts.find((found) => found.name === name);
    const script = {
      name,
      content,
      enabled: activate || (existing?.enabled ?? false),
    };
    yield* existing === undefined
      ? send(client, 'POST', '/auth/filters/scripts', {
          body: Schema.encodeSync(ApiScript)(script),
        })
      : send(client, 'PATCH', '/auth/filters/scripts', {
          body: Schema.encodeSync(ApiScriptChange)({
            oldName: name,
            ...script,
          }),
        });
    const scripts = yield* listScripts(client);
    const active = scripts.some((saved) => saved.name === name && saved.active);
    return { name, active, warnings: null };
  });
