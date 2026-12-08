import type { InfomaniakFetch } from './infomaniak-client';
import { makeInfomaniakClient } from './infomaniak-client';
import type { MailRule } from './infomaniak-filters';

type Condition = MailRule['conditions'][number];
type Action = MailRule['actions'][number];

// Rules and scripts as Infomaniak's API sends them.
export type ApiRule = {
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

export type MailboxState = {
  useScripts: boolean;
  rules: Array<ApiRule>;
  scripts: Array<ApiScript>;
};

const mailboxRoot = '/1/mail_hostings/566399/mailboxes/me';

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
export const fakeApi = (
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
