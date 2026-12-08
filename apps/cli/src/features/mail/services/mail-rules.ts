import { Context, Effect, Layer } from 'effect';
import { mailAccount } from '../../../shared/accounts/account';
import { AccountConfig } from '../../../shared/accounts/config';
import { InfomaniakError, type MailError } from '../errors/errors';
import { Infomaniak } from './infomaniak';
import { type InfomaniakClient, isInfomaniak } from './infomaniak-client';
import {
  addRule,
  deleteRule,
  listRules,
  type MailRule,
  updateRule,
} from './infomaniak-filters';

// The filter rules of Infomaniak mailboxes, which other mail servers do not
// have; they filter with Sieve scripts instead.
const makeMailRules = Effect.gen(function* () {
  const config = yield* AccountConfig;
  const infomaniak = yield* Infomaniak;
  const withClient = <A>(
    email: string,
    use: (client: InfomaniakClient) => Effect.Effect<A, MailError>,
  ): Effect.Effect<A, MailError> =>
    Effect.gen(function* () {
      const account = yield* config
        .getAccount(email)
        .pipe(Effect.flatMap(mailAccount));
      if (!isInfomaniak(account.mail)) {
        return yield* new InfomaniakError({
          message: `${account.email} is not an Infomaniak mailbox, and only Infomaniak mailboxes have rules. On a mail server with ManageSieve, use "pim mail sieve" for its filters`,
        });
      }
      return yield* use(yield* infomaniak.client(account));
    });
  return {
    list: (email: string): Effect.Effect<ReadonlyArray<MailRule>, MailError> =>
      withClient(email, listRules),
    add: (
      email: string,
      rule: MailRule,
    ): Effect.Effect<ReadonlyArray<MailRule>, MailError> =>
      withClient(email, (client) => addRule(client, rule)),
    update: (
      email: string,
      name: string,
      rule: MailRule,
    ): Effect.Effect<ReadonlyArray<MailRule>, MailError> =>
      withClient(email, (client) => updateRule(client, name, rule)),
    remove: (
      email: string,
      name: string,
    ): Effect.Effect<ReadonlyArray<MailRule>, MailError> =>
      withClient(email, (client) => deleteRule(client, name)),
  } as const;
});

export class MailRules extends Context.Service<
  MailRules,
  Effect.Success<typeof makeMailRules>
>()('mail/MailRules') {
  static readonly layer = Layer.effect(MailRules, makeMailRules).pipe(
    Layer.provide([AccountConfig.layer, Infomaniak.layer]),
  );
}
