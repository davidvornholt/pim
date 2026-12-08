import { describe, expect, it } from 'bun:test';
import { Effect, Layer, Option } from 'effect';
import type { Account } from '../../../shared/accounts/account';
import { AccountConfig } from '../../../shared/accounts/config';
import { type CredentialKind, Secrets } from '../../../shared/accounts/secrets';
import { MicrosoftAuth } from '../../../shared/microsoft/auth';
import { Imap, makeImap } from './imap';

// A port nothing listens on, so every connection fails at once.
const closedPort = (): number => {
  const server = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: { data: () => undefined },
  });
  const { port } = server;
  server.stop(true);
  return port;
};

const account: Account = {
  email: 'me@example.com',
  name: 'Me',
  mail: {
    host: '127.0.0.1',
    port: closedPort(),
    secure: true,
    user: 'me@example.com',
    auth: 'microsoft',
  },
};

describe('Imap with a cached Microsoft access token', () => {
  it('trades the refresh token again after a connection failed', async () => {
    const keyring = new Map<string, string>([
      ['mail:me@example.com', 'stored'],
    ]);
    const refreshed: Array<string> = [];
    const layer = Layer.effect(Imap, makeImap).pipe(
      Layer.provide([
        Layer.succeed(
          AccountConfig,
          AccountConfig.of({
            accounts: [account],
            emails: [account.email],
            getAccount: () => Effect.succeed(account),
          }),
        ),
        Layer.succeed(
          Secrets,
          Secrets.of({
            getCredential: (kind: CredentialKind, email: string) =>
              Effect.succeed(keyring.get(`${kind}:${email}`) ?? ''),
            setCredential: (kind, email, credential) =>
              Effect.sync(() => {
                keyring.set(`${kind}:${email}`, credential);
              }),
            getCachedToken: (kind, email) =>
              Effect.sync(() =>
                Option.fromNullishOr(
                  keyring.get(`${kind}-access-token:${email}`),
                ),
              ),
            setCachedToken: (kind, email, cached) =>
              Effect.sync(() => {
                keyring.set(`${kind}-access-token:${email}`, cached);
              }),
          }),
        ),
        Layer.succeed(MicrosoftAuth, {
          refresh: (_app: unknown, _email: string, refreshToken: string) =>
            Effect.sync(() => {
              refreshed.push(refreshToken);
              return {
                accessToken: 'access',
                refreshToken,
                expiresInSeconds: 3600,
              };
            }),
        } as unknown as typeof MicrosoftAuth.Service),
      ]),
    );
    const listFolders = Imap.pipe(
      Effect.flatMap((imap) => imap.listFolders(account.email)),
      Effect.provide(layer),
      Effect.result,
    );

    await Effect.runPromise(listFolders);
    await Effect.runPromise(listFolders);

    expect(refreshed).toEqual(['stored', 'stored']);
  });
});
