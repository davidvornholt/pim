import { describe, expect, it } from 'bun:test';
import { Effect, Option } from 'effect';
import { freshAccessToken } from './access-token';
import type { MicrosoftApp, MicrosoftTokens } from './auth';

const app: MicrosoftApp = {
  clientId: '00000000-0000-4000-8000-000000000001',
  scope: 'https://graph.microsoft.com/Calendars.Read offline_access',
  credential: 'graph',
};

describe('freshAccessToken', () => {
  // A keyring with one sign-in and its cached access token, and a Microsoft
  // that hands out numbered access tokens lasting the given time.
  const keyringWith = (options: {
    readonly rotated: (current: string) => string;
    readonly expiresInSeconds?: number;
  }) => {
    const keyring = { refreshToken: 'first', cached: Option.none<string>() };
    const refreshed: Array<string> = [];
    const token = (target: MicrosoftApp = app) =>
      freshAccessToken(keyring.refreshToken, target, {
        refresh: (current): Effect.Effect<MicrosoftTokens> =>
          Effect.sync(() => {
            refreshed.push(current);
            return {
              accessToken: `access ${refreshed.length}`,
              refreshToken: options.rotated(current),
              ...(options.expiresInSeconds === undefined
                ? {}
                : { expiresInSeconds: options.expiresInSeconds }),
            };
          }),
        store: (rotated) =>
          Effect.sync(() => {
            keyring.refreshToken = rotated;
          }),
        cache: {
          read: Effect.sync(() => keyring.cached),
          write: (cached) =>
            Effect.sync(() => {
              keyring.cached = Option.some(cached);
            }),
        },
      });
    return { keyring, refreshed, token };
  };
  const hour = 3600;

  it('stores a rotated refresh token', async () => {
    const { keyring, token } = keyringWith({ rotated: () => 'rotated' });
    expect(await Effect.runPromise(token())).toBe('access 1');
    expect(keyring.refreshToken).toBe('rotated');
  });

  it('reuses the access token while it lasts', async () => {
    const { refreshed, token } = keyringWith({
      rotated: () => 'rotated',
      expiresInSeconds: hour,
    });
    expect(await Effect.runPromise(token())).toBe('access 1');
    expect(await Effect.runPromise(token())).toBe('access 1');
    expect(refreshed).toEqual(['first']);
  });

  it('trades again when the access token has less than five minutes left', async () => {
    const { refreshed, token } = keyringWith({
      rotated: () => 'rotated',
      expiresInSeconds: 4 * 60,
    });
    await Effect.runPromise(token());
    expect(await Effect.runPromise(token())).toBe('access 2');
    expect(refreshed).toEqual(['first', 'rotated']);
  });

  it('trades again after a new sign-in', async () => {
    const { keyring, refreshed, token } = keyringWith({
      rotated: (current) => current,
      expiresInSeconds: hour,
    });
    await Effect.runPromise(token());
    keyring.refreshToken = 'signed in again';
    expect(await Effect.runPromise(token())).toBe('access 2');
    expect(refreshed).toEqual(['first', 'signed in again']);
  });

  it('trades again for an app that asks for other access', async () => {
    const { refreshed, token } = keyringWith({
      rotated: (current) => current,
      expiresInSeconds: hour,
    });
    await Effect.runPromise(token());
    expect(
      await Effect.runPromise(token({ ...app, scope: `${app.scope} more` })),
    ).toBe('access 2');
    expect(refreshed).toEqual(['first', 'first']);
  });

  it('keeps no access token whose lifetime Microsoft left out', async () => {
    const { keyring, refreshed, token } = keyringWith({
      rotated: (current) => current,
    });
    await Effect.runPromise(token());
    expect(await Effect.runPromise(token())).toBe('access 2');
    expect(refreshed).toEqual(['first', 'first']);
    expect(keyring.cached).toEqual(Option.none());
  });

  it('trades when the cached entry is unreadable', async () => {
    const { keyring, refreshed, token } = keyringWith({
      rotated: (current) => current,
      expiresInSeconds: hour,
    });
    keyring.cached = Option.some('not json');
    expect(await Effect.runPromise(token())).toBe('access 1');
    expect(refreshed).toEqual(['first']);
  });

  it('leaves the refresh token alone when Microsoft keeps it', async () => {
    let stores = 0;
    const token = freshAccessToken('current', app, {
      refresh: (current): Effect.Effect<MicrosoftTokens> =>
        Effect.succeed({
          accessToken: `access for ${current}`,
          refreshToken: current,
        }),
      store: () =>
        Effect.sync(() => {
          stores += 1;
        }),
      cache: { read: Effect.succeed(Option.none()), write: () => Effect.void },
    });
    expect(await Effect.runPromise(token)).toBe('access for current');
    expect(stores).toBe(0);
  });
});
