import { describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import {
  type InfomaniakFetch,
  makeInfomaniakClient,
} from './infomaniak-client';
import {
  addRule,
  deleteRule,
  getScript,
  listRules,
  listScripts,
  type MailRule,
  putScript,
  updateRule,
} from './infomaniak-filters';

type Condition = MailRule['conditions'][number];
type Action = MailRule['actions'][number];

// Rules and scripts as Infomaniak's API sends them.
type ApiRule = {
  readonly name: string;
  readonly is_enabled: boolean;
  readonly has_all_of: boolean;
  readonly conditions: ReadonlyArray<Condition>;
  readonly actions: ReadonlyArray<Action>;
  readonly template_id: null;
};

type ApiScript = {
  readonly name: string;
  readonly is_enabled: boolean;
  readonly content: string;
};

type MailboxState = {
  useScripts: boolean;
  rules: Array<ApiRule>;
  scripts: Array<ApiScript>;
};

const mailboxRoot = '/1/mail_hostings/566399/mailboxes/me';

const googleRule: ApiRule = {
  name: 'Google',
  is_enabled: true,
  has_all_of: false,
  conditions: [{ property: 'from', operator: 'contains', value: 'google.com' }],
  actions: [{ type: 'move', value: 'INBOX/Services/Google' }],
  template_id: null,
};

const amazon: MailRule = {
  name: 'Amazon',
  enabled: true,
  matchAll: false,
  conditions: [{ property: 'from', operator: 'contains', value: 'amazon.de' }],
  actions: [{ type: 'move', value: 'INBOX/E-Commerce/Amazon' }],
};

const mailboxes = [
  {
    id: 1,
    mailbox: {
      mailbox_name: 'other',
      mailbox_email: 'other@example.com',
      service_mail_id: 1,
    },
  },
  {
    id: 2,
    mailbox: {
      mailbox_name: 'me',
      mailbox_email: 'Me@Example.com',
      service_mail_id: 566_399,
    },
  },
];

type Request = {
  readonly query: URLSearchParams;
  readonly body: Record<string, unknown>;
};

// What the fake API does for each request below the mailbox.
const routes: Record<
  string,
  (state: MailboxState, request: Request) => unknown
> = {
  'GET /auth/filters': (state) => ({
    use_scripts: state.useScripts,
    prevent_script: false,
    filters: state.rules,
    scripts: state.scripts,
    script: '',
    templates: [],
  }),
  'POST /auth/filters': (state, { body }) => {
    state.rules.push({ ...(body as ApiRule), template_id: null });
    return true;
  },
  'PATCH /auth/filters': (state, { body }) => {
    const { old_name: oldName, ...rule } = body;
    state.rules = state.rules.map((found) =>
      found.name === oldName
        ? { ...(rule as ApiRule), template_id: null }
        : found,
    );
    return true;
  },
  'DELETE /auth/filters': (state, { query }) => {
    state.rules = state.rules.filter(
      (found) => found.name !== query.get('name'),
    );
    return true;
  },
  'POST /auth/filters/scripts': (state, { body }) => {
    state.scripts.push(body as ApiScript);
    return true;
  },
  'PATCH /auth/filters/scripts': (state, { body }) => {
    const { old_name: oldName, ...script } = body;
    state.scripts = state.scripts.map((found) =>
      found.name === oldName ? (script as ApiScript) : found,
    );
    return true;
  },
};

const success = (data: unknown) =>
  Promise.resolve(Response.json({ result: 'success', data }));

const rejected = () =>
  Promise.resolve(
    Response.json(
      {
        result: 'error',
        error: { code: 'not_authorized', description: 'Not authorized.' },
      },
      { status: 401 },
    ),
  );

// A fake Infomaniak API with the user's mailboxes, which records the
// requests about the mailbox and applies them as Infomaniak would.
const fakeApi = (
  state: MailboxState,
  login = {
    account: 'me@example.com',
    mailbox: 'me@example.com',
    token: 'token',
  },
) => {
  const sent: Array<string> = [];
  const fetch: InfomaniakFetch = (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.headers.authorization !== 'Bearer token') {
      return rejected();
    }
    if (pathname === '/1/mail_hostings/accesses/webmail') {
      return success(mailboxes);
    }
    const route = `${init.method} ${pathname.replace(mailboxRoot, '')}`;
    sent.push(
      [route, searchParams.toString(), init.body ?? '']
        .filter((part) => part !== '')
        .join(' '),
    );
    const body: Record<string, unknown> =
      init.body === undefined ? {} : JSON.parse(init.body);
    return success(routes[route]?.(state, { query: searchParams, body }));
  };
  return { sent, client: makeInfomaniakClient(login, fetch) };
};

const rulesMailbox = () =>
  fakeApi({ useScripts: false, rules: [googleRule], scripts: [] });

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const failureOf = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flip(effect));

describe('Infomaniak rules', () => {
  it('lists the rules with pim names for their fields', async () => {
    const { client } = rulesMailbox();

    expect(await run(listRules(client))).toEqual([
      {
        name: 'Google',
        enabled: true,
        matchAll: false,
        conditions: googleRule.conditions,
        actions: googleRule.actions,
      },
    ]);
  });

  it("adds a rule in Infomaniak's fields and prints all rules", async () => {
    const { client, sent } = rulesMailbox();

    const rules = await run(addRule(client, amazon));

    expect(rules.map(({ name }) => name)).toEqual(['Google', 'Amazon']);
    expect(sent).toEqual([
      'GET /auth/filters',
      `POST /auth/filters ${JSON.stringify({
        name: 'Amazon',
        is_enabled: true,
        has_all_of: false,
        conditions: amazon.conditions,
        actions: amazon.actions,
      })}`,
      'GET /auth/filters',
    ]);
  });

  it('refuses a second rule with the same name', async () => {
    const { client, sent } = rulesMailbox();

    const error = await failureOf(
      addRule(client, { ...amazon, name: 'Google' }),
    );

    expect(error.message).toContain('already has a rule named "Google"');
    expect(sent).toEqual(['GET /auth/filters']);
  });

  it('replaces a rule by its old name, which may change', async () => {
    const { client, sent } = rulesMailbox();

    const rules = await run(
      updateRule(client, 'Google', {
        ...amazon,
        name: 'Google mail',
        actions: [{ type: 'move', value: 'INBOX/Google' }],
      }),
    );

    expect(rules.map(({ name, actions }) => [name, actions])).toEqual([
      ['Google mail', [{ type: 'move', value: 'INBOX/Google' }]],
    ]);
    expect(sent[1]).toStartWith(
      'PATCH /auth/filters {"old_name":"Google","name":"Google mail",',
    );
  });

  it('names the rules when the one to change does not exist', async () => {
    const { client, sent } = rulesMailbox();

    const error = await failureOf(deleteRule(client, 'Gogle'));

    expect(error.message).toBe(
      'me@example.com has no rule named "Gogle". Its rules: "Google"',
    );
    expect(sent).toEqual(['GET /auth/filters']);
  });

  it('deletes a rule by name', async () => {
    const { client, sent } = rulesMailbox();

    expect(await run(deleteRule(client, 'Google'))).toEqual([]);
    expect(sent[1]).toBe('DELETE /auth/filters name=Google');
  });

  it('points to Sieve when the mailbox runs scripts', async () => {
    const { client } = fakeApi({ useScripts: true, rules: [], scripts: [] });

    const error = await failureOf(listRules(client));

    expect(error.message).toContain('Use "pim mail sieve" instead');
  });
});

describe('Infomaniak API access', () => {
  it('asks for a new token when Infomaniak rejects it', async () => {
    const { client } = fakeApi(
      { useScripts: false, rules: [], scripts: [] },
      {
        account: 'me@example.com',
        mailbox: 'me@example.com',
        token: 'revoked',
      },
    );

    expect((await failureOf(listRules(client))).message).toBe(
      'The Infomaniak API rejected the API token of me@example.com (HTTP 401: not_authorized: Not authorized.). Ask the user to create a token with the scope "mail" at https://manager.infomaniak.com/v3/ng/accounts/token/list and run: pim login --account me@example.com --only infomaniak',
    );
  });

  it("says so when the token's user cannot open the mailbox", async () => {
    const { client } = fakeApi(
      { useScripts: false, rules: [], scripts: [] },
      {
        account: 'someone@example.com',
        mailbox: 'someone@example.com',
        token: 'token',
      },
    );

    expect((await failureOf(listRules(client))).message).toStartWith(
      'The Infomaniak user of the API token stored for someone@example.com has no access to the mailbox someone@example.com',
    );
  });

  it("finds the mailbox by the account's mail user, not its name in pim", async () => {
    const { client, sent } = fakeApi(
      { useScripts: false, rules: [googleRule], scripts: [] },
      {
        account: 'other@example.com',
        mailbox: 'me@example.com',
        token: 'token',
      },
    );

    await run(deleteRule(client, 'Google'));

    expect(sent).toEqual([
      'GET /auth/filters',
      'DELETE /auth/filters name=Google',
      'GET /auth/filters',
    ]);
  });
});

describe('Infomaniak Sieve scripts', () => {
  const scriptsMailbox = () =>
    fakeApi({
      useScripts: true,
      rules: [],
      scripts: [{ name: 'main', is_enabled: true, content: 'keep;' }],
    });

  it('lists and reads the scripts', async () => {
    const { client } = scriptsMailbox();

    expect(await run(listScripts(client))).toEqual([
      { name: 'main', active: true },
    ]);
    expect(await run(getScript(client, 'main'))).toBe('keep;');
  });

  it('replaces a script and keeps it active', async () => {
    const { client, sent } = scriptsMailbox();

    expect(await run(putScript(client, 'main', 'discard;', false))).toEqual({
      name: 'main',
      active: true,
      warnings: null,
    });
    expect(sent[1]).toBe(
      'PATCH /auth/filters/scripts {"old_name":"main","name":"main","is_enabled":true,"content":"discard;"}',
    );
  });

  it('creates a script, active only with activate', async () => {
    const { client, sent } = scriptsMailbox();

    expect(await run(putScript(client, 'new', 'stop;', false))).toEqual({
      name: 'new',
      active: false,
      warnings: null,
    });
    expect(sent[1]).toBe(
      'POST /auth/filters/scripts {"name":"new","is_enabled":false,"content":"stop;"}',
    );
  });

  it('points to the rules when the mailbox does not run scripts', async () => {
    const { client } = rulesMailbox();

    const error = await failureOf(getScript(client, 'main'));

    expect(error.message).toContain('Use "pim mail rules" instead');
  });
});
