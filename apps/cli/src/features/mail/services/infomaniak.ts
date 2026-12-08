import { Context, Effect, Layer } from 'effect';
import type { MailAccount } from '../../../shared/accounts/account';
import { Secrets } from '../../../shared/accounts/secrets';
import type {
  KeyringError,
  MissingCredentialsError,
} from '../../../shared/errors/accounts';
import {
  type InfomaniakClient,
  type InfomaniakFetch,
  makeInfomaniakClient,
} from './infomaniak-client';

export const makeInfomaniak = (fetch: InfomaniakFetch) =>
  Effect.gen(function* () {
    const secrets = yield* Secrets;
    const clientWith = (account: MailAccount, token: string) =>
      makeInfomaniakClient(
        { account: account.email, mailbox: account.mail.user, token },
        fetch,
      );
    return Infomaniak.of({
      clientWith,
      client: (account) =>
        secrets
          .getCredential('infomaniak', account.email)
          .pipe(Effect.map((token) => clientWith(account, token))),
    });
  });

// Infomaniak's API, which pim uses for the mail filters of Infomaniak
// mailboxes because their mail host has no ManageSieve.
export class Infomaniak extends Context.Service<
  Infomaniak,
  {
    // A client with the account's stored API token.
    readonly client: (
      account: MailAccount,
    ) => Effect.Effect<
      InfomaniakClient,
      MissingCredentialsError | KeyringError
    >;
    // A client for a token that is not stored yet, to verify it.
    readonly clientWith: (
      account: MailAccount,
      token: string,
    ) => InfomaniakClient;
  }
>()('mail/Infomaniak') {
  static readonly layer = Layer.effect(
    Infomaniak,
    makeInfomaniak((url, init) =>
      fetch(url, {
        method: init.method,
        headers: { ...init.headers },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: init.signal,
      }),
    ),
  ).pipe(Layer.provide(Secrets.layer));
}
