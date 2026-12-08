import { Context, Effect, Layer } from 'effect';
import { mailAccount } from '../../../shared/accounts/account';
import { AccountConfig } from '../../../shared/accounts/config';
import { Secrets } from '../../../shared/accounts/secrets';
import { type MailError, SieveError } from '../errors/errors';
import type { SavedSieveScript, SieveScript } from '../schemas/mail';
import { Infomaniak } from './infomaniak';
import { type InfomaniakClient, isInfomaniak } from './infomaniak-client';
import { getScript, listScripts, putScript } from './infomaniak-filters';
import {
  logIn,
  makeSession,
  openWire,
  type SieveSession,
  saveScript,
  sievePort,
} from './managesieve';

const makeSieve = Effect.gen(function* () {
  const config = yield* AccountConfig;
  const secrets = yield* Secrets;
  const infomaniak = yield* Infomaniak;
  // Infomaniak's mail host has no ManageSieve, so its scripts go through
  // Infomaniak's API.
  const withSession = <A>(
    email: string,
    use: (session: SieveSession) => Effect.Effect<A, SieveError>,
    viaApi: (client: InfomaniakClient) => Effect.Effect<A, MailError>,
  ): Effect.Effect<A, MailError> =>
    Effect.gen(function* () {
      const account = yield* config
        .getAccount(email)
        .pipe(Effect.flatMap(mailAccount));
      if (isInfomaniak(account.mail)) {
        return yield* viaApi(yield* infomaniak.client(account));
      }
      if (account.mail.auth === 'microsoft') {
        return yield* new SieveError({
          message: `${account.email} signs in with Microsoft, whose mailboxes have no Sieve filters`,
        });
      }
      const password = yield* secrets.getCredential('mail', account.email);
      const wire = yield* openWire(account.mail.host, sievePort);
      yield* logIn(wire, account.mail.user, password);
      return yield* use(makeSession(wire));
    }).pipe(Effect.scoped);
  return {
    list: (
      email: string,
    ): Effect.Effect<ReadonlyArray<SieveScript>, MailError> =>
      withSession(email, (session) => session.listScripts, listScripts),
    get: (email: string, name: string): Effect.Effect<string, MailError> =>
      withSession(
        email,
        (session) => session.getScript(name),
        (client) => getScript(client, name),
      ),
    put: (
      email: string,
      name: string,
      script: string,
      activate: boolean,
    ): Effect.Effect<SavedSieveScript, MailError> =>
      withSession(
        email,
        (session) => saveScript(session, name, script, activate),
        (client) => putScript(client, name, script, activate),
      ),
  } as const;
});

export class Sieve extends Context.Service<
  Sieve,
  Effect.Success<typeof makeSieve>
>()('mail/Sieve') {
  static readonly layer = Layer.effect(Sieve, makeSieve).pipe(
    Layer.provide([AccountConfig.layer, Secrets.layer, Infomaniak.layer]),
  );
}
