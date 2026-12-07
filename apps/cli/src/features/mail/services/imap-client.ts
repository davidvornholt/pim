import { Duration, Effect, Exit, Fiber, Ref, type Scope } from 'effect';
import { ImapFlow } from 'imapflow';
import type { MailAccount } from '../../../shared/accounts/account';
import {
  AccountSearchTimeoutError,
  ImapError,
  type MailError,
} from '../errors/errors';

export type WarmClient = {
  usable: boolean;
  close: () => void;
  logout: () => Promise<void>;
};

const accountSearchTimeoutSeconds = 30;
const retiredClients = new WeakSet<object>();

const beginRetirement = (client: object): boolean => {
  if (retiredClients.has(client)) {
    return false;
  }
  retiredClients.add(client);
  return true;
};

export const retireClient = (client: WarmClient): Effect.Effect<void> =>
  Effect.sync(() => {
    if (beginRetirement(client)) {
      client.close();
    }
  });

// A password for password accounts, or a Microsoft access token for XOAUTH2.
export type ImapLogin =
  | { readonly pass: string }
  | { readonly accessToken: string };

export const makeClient = (
  { mail }: MailAccount,
  login: ImapLogin,
): ImapFlow => {
  const client = new ImapFlow({
    host: mail.host,
    port: mail.port,
    secure: mail.secure,
    // Force STARTTLS on non-implicit-TLS connections so the credential is never sent in cleartext; leave it unset for secure=true, which imapflow rejects alongside doSTARTTLS.
    doSTARTTLS: mail.secure ? undefined : true,
    auth: { user: mail.user, ...login },
    logger: false,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    // Backstop for operations outside global search and for connection phases.
    socketTimeout: 60_000,
  });
  client.on('error', () => {
    Effect.runSync(retireClient(client));
  });
  return client;
};

// The tag, status, and response code before a server's reason, such as
// "3 NO [AUTHENTICATIONFAILED] ".
const replyPrefix = /^\S+\s+(?:NO|BAD)\s+(?:\[[^\]]*\]\s*)?/u;
const finalPeriod = /\.$/u;

// imapflow marks a rejected login with authenticationFailed and keeps the
// server's reply, such as "3 NO [AUTHENTICATIONFAILED] Invalid credentials".
// Resolves to the server's reason, or undefined for other failures.
const loginRejection = (cause: unknown): string | undefined => {
  if (
    typeof cause !== 'object' ||
    cause === null ||
    !('authenticationFailed' in cause) ||
    cause.authenticationFailed !== true
  ) {
    return undefined;
  }
  const reply =
    'response' in cause && typeof cause.response === 'string'
      ? cause.response
      : '';
  const reason = reply.replace(replyPrefix, '').trim().replace(finalPeriod, '');
  return reason || (cause instanceof Error ? cause.message : 'no reason given');
};

const rejectedLoginMessage = ({ mail }: MailAccount, reason: string): string =>
  mail.auth === 'password'
    ? `${mail.host} rejected the password: ${reason}. Check the password; some providers, such as Gmail, require an app password.`
    : `${mail.host} rejected the Microsoft sign-in: ${reason}. Check that the sign-in used ${mail.user} and that the mailbox allows IMAP.`;

export const connectClient = (
  client: ImapFlow,
  account: MailAccount,
): Effect.Effect<void, ImapError> =>
  Effect.tryPromise({
    try: () => client.connect(),
    catch: (cause) => {
      const reason = loginRejection(cause);
      return new ImapError({
        message:
          reason === undefined
            ? `connect to ${account.mail.host} failed: ${String(cause)}`
            : rejectedLoginMessage(account, reason),
      });
    },
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit) ? retireClient(client) : Effect.void,
    ),
  );

// A further connection for a search to spread folders over. Closing the
// scope closes it.
export const openConnection = (
  account: MailAccount,
  login: ImapLogin,
): Effect.Effect<ImapFlow, ImapError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => makeClient(account, login)),
    retireClient,
  ).pipe(Effect.tap((client) => connectClient(client, account)));

export const closeClient = (client: WarmClient): Effect.Effect<void> =>
  Effect.suspend(() =>
    beginRetirement(client)
      ? Effect.promise(() => client.logout().catch(() => undefined))
      : Effect.void,
  );

// Lets a timeout or caller interruption return without waiting for `self` to
// finish: `self` runs in a detached fiber, and interrupting the caller only
// signals that fiber. Effect 4 removed `Effect.disconnect`, which did this.
// The fiber starts at once, as in Effect 3, so work is under way before a
// caller can retire its client.
export const disconnect = <A, E, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.flatMap(
      Effect.forkDetach(restore(self), { startImmediately: true }),
      (fiber) =>
        restore(Fiber.join(fiber)).pipe(
          Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(fiber))),
        ),
    ),
  );

export const withClientSearchDeadline = <Client, Result>(
  account: string,
  client: Client,
  search: (client: Client) => Effect.Effect<Result, MailError>,
  retire: Effect.Effect<void>,
): Effect.Effect<Result, MailError> =>
  Effect.gen(function* () {
    const retired = yield* Ref.make(false);
    const retireOnce = Ref.modify(retired, (alreadyRetired) => [
      alreadyRetired,
      true,
    ]).pipe(
      Effect.flatMap((alreadyRetired) =>
        alreadyRetired ? Effect.void : retire,
      ),
    );
    return yield* search(client).pipe(
      // The deadline may win while native IMAP promises or iterators continue.
      disconnect,
      Effect.timeoutOrElse({
        duration: Duration.seconds(accountSearchTimeoutSeconds),
        orElse: () =>
          Effect.fail(
            new AccountSearchTimeoutError({
              account,
              message: `Search for ${account} did not complete within ${accountSearchTimeoutSeconds} seconds. Retry with this account alone or check the server.`,
            }),
          ),
      }),
      // Keep retirement outside disconnect so caller interruption also owns it.
      Effect.ensuring(retireOnce),
    );
  });
