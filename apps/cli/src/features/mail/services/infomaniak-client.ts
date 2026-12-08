import { Duration, Effect, Schema } from 'effect';
import type { MailSettings } from '../../../shared/accounts/account';
import { loginCommand } from '../../../shared/accounts/secrets';
import { InfomaniakError } from '../errors/errors';

// Infomaniak serves IMAP for its mailboxes on this host, but no ManageSieve,
// so pim reaches their filters through Infomaniak's API instead.
const infomaniakMailHost = 'mail.infomaniak.com';

export const isInfomaniak = (mail: MailSettings): boolean =>
  mail.host.toLowerCase() === infomaniakMailHost;

// Where the user creates the API token that `pim login --only infomaniak`
// asks for. It needs the scope "mail".
export const infomaniakTokenPage =
  'https://manager.infomaniak.com/v3/ng/accounts/token/list';

const apiRoot = 'https://api.infomaniak.com';
const requestTimeoutSeconds = 30;
const unauthorized = 401;
// The user has a few mailboxes, so one page holds them all.
const mailboxesPerPage = '1000';

export type InfomaniakMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE';

// Sends a request. Injected so tests run without the network.
export type InfomaniakFetch = (
  url: string,
  init: {
    readonly method: InfomaniakMethod;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly signal: AbortSignal;
  },
) => Promise<Response>;

// Query parameters as name and value pairs.
type Query = ReadonlyArray<readonly [string, string]>;

export type InfomaniakRequest = {
  readonly method: InfomaniakMethod;
  // Below the mailbox, such as /auth/filters.
  readonly path: string;
  readonly query?: Query;
  // Sent as JSON.
  readonly body?: unknown;
};

export type InfomaniakClient = {
  readonly account: string;
  // Sends a request about the account's mailbox and returns the data of the
  // answer.
  readonly mailbox: (
    request: InfomaniakRequest,
  ) => Effect.Effect<unknown, InfomaniakError>;
};

// account names the pim account in messages and the keyring; mailbox is the
// address the API knows the mailbox by, the account's mail user.
type Login = {
  readonly account: string;
  readonly mailbox: string;
  readonly token: string;
};

// Every answer wraps its payload in data, or describes an error.
const Envelope = Schema.Struct({
  result: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(
    Schema.Struct({
      code: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
    }),
  ),
});

// A mailbox the token's user can open in the webmail. The API names it by
// its mail hosting and the part of the address before the @.
const MailboxAccess = Schema.Struct({
  mailbox: Schema.Struct({
    name: Schema.String,
    email: Schema.String,
    hostingId: Schema.Number,
  }).pipe(
    Schema.encodeKeys({
      name: 'mailbox_name',
      email: 'mailbox_email',
      hostingId: 'service_mail_id',
    }),
  ),
});

const failure = (message: string) => new InfomaniakError({ message });

const describeError = (body: unknown): string => {
  const decoded = Schema.decodeUnknownOption(Envelope)(body);
  if (decoded._tag === 'None' || decoded.value.error === undefined) {
    return '';
  }
  const { code, description } = decoded.value.error;
  const parts = [code, description].filter((part) => part !== undefined);
  return parts.length === 0 ? '' : `: ${parts.join(': ')}`;
};

type Call = {
  readonly method: InfomaniakMethod;
  readonly path: string;
  readonly query: Query;
  readonly body: unknown;
};

const send = (
  { account, token }: Login,
  fetch: InfomaniakFetch,
  { method, path, query, body }: Call,
) =>
  Effect.tryPromise({
    try: async (signal) => {
      const search = new URLSearchParams(
        query.map(([name, value]) => [name, value]),
      ).toString();
      const response = await fetch(
        `${apiRoot}${path}${search === '' ? '' : `?${search}`}`,
        {
          method,
          headers: {
            authorization: `Bearer ${token}`,
            accept: 'application/json',
            ...(body === undefined
              ? {}
              : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal,
        },
      );
      const answer: unknown = await response.json().catch(() => undefined);
      return { status: response.status, ok: response.ok, answer };
    },
    catch: (cause) =>
      failure(
        `The Infomaniak API request for ${account} failed: ${String(cause)}`,
      ),
  }).pipe(
    Effect.timeoutOrElse({
      duration: Duration.seconds(requestTimeoutSeconds),
      orElse: () =>
        Effect.fail(
          failure(
            `The Infomaniak API did not answer within ${requestTimeoutSeconds} seconds for ${account}${method === 'GET' ? '' : '. It may have made the change anyway: list the filters again before you retry'}`,
          ),
        ),
    }),
  );

const call = (
  login: Login,
  fetch: InfomaniakFetch,
  request: Call,
): Effect.Effect<unknown, InfomaniakError> =>
  send(login, fetch, request).pipe(
    Effect.flatMap(({ status, ok, answer }) => {
      if (status === unauthorized) {
        return Effect.fail(
          failure(
            `The Infomaniak API rejected the API token of ${login.account} (HTTP 401${describeError(answer)}). Ask the user to create a token with the scope "mail" at ${infomaniakTokenPage} and run: ${loginCommand('infomaniak', login.account)}`,
          ),
        );
      }
      const decoded = Schema.decodeUnknownOption(Envelope)(answer);
      if (
        !ok ||
        decoded._tag === 'None' ||
        decoded.value.result !== 'success'
      ) {
        return Effect.fail(
          failure(
            `The Infomaniak API failed on ${request.method} ${request.path} for ${login.account} (HTTP ${status}${describeError(answer)})`,
          ),
        );
      }
      return Effect.succeed(decoded.value.data);
    }),
  );

// Finds the mail hosting and name of the account's mailbox among those the
// token's user can open in the webmail.
const findMailbox = (login: Login, fetch: InfomaniakFetch) =>
  call(login, fetch, {
    method: 'GET',
    path: '/1/mail_hostings/accesses/webmail',
    query: [
      ['with', 'mailbox'],
      ['per_page', mailboxesPerPage],
    ],
    body: undefined,
  }).pipe(
    Effect.flatMap((data) =>
      Schema.decodeUnknownEffect(Schema.Array(MailboxAccess))(data).pipe(
        Effect.mapError(() =>
          failure(
            `The Infomaniak API sent an unexpected list of mailboxes for ${login.account}`,
          ),
        ),
      ),
    ),
    Effect.flatMap((accesses) => {
      const found = accesses.find(
        ({ mailbox }) =>
          mailbox.email.toLowerCase() === login.mailbox.toLowerCase(),
      );
      return found === undefined
        ? Effect.fail(
            failure(
              `The Infomaniak user of the API token stored for ${login.account} has no access to the mailbox ${login.mailbox}. Ask the user to create the token as the Infomaniak user who has the mailbox in the webmail, and run: ${loginCommand('infomaniak', login.account)}`,
            ),
          )
        : Effect.succeed(
            `/1/mail_hostings/${found.mailbox.hostingId}/mailboxes/${encodeURIComponent(found.mailbox.name)}`,
          );
    }),
  );

export const makeInfomaniakClient = (
  login: Login,
  fetch: InfomaniakFetch,
): InfomaniakClient => {
  // The mailbox's path, once a request found it.
  let mailboxRoot: string | undefined;
  const root = Effect.suspend(() =>
    mailboxRoot === undefined
      ? findMailbox(login, fetch).pipe(
          Effect.tap((found) =>
            Effect.sync(() => {
              mailboxRoot = found;
            }),
          ),
        )
      : Effect.succeed(mailboxRoot),
  );
  return {
    account: login.account,
    mailbox: ({ method, path, query, body }) =>
      root.pipe(
        Effect.flatMap((found) =>
          call(login, fetch, {
            method,
            path: `${found}${path}`,
            query: query ?? [],
            body,
          }),
        ),
      ),
  };
};
