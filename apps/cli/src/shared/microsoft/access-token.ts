import { Clock, Duration, Effect, Option, Schema } from 'effect';
import type { MicrosoftApp, MicrosoftTokens } from './auth';

// A Microsoft access token lasts about an hour. Trading the refresh token for
// one takes about 300 ms, so the keyring keeps the last access token for the
// commands that follow. Each trade also keeps the rotated refresh token, which
// extends the sign-in that would otherwise expire 90 days after `pim login`.
//
// The cached token counts only for the refresh token stored next to it, so a
// new `pim login` makes the next command trade again. When Microsoft rejects a
// cached token, it has revoked the sign-in, refresh token included, so only
// that new `pim login` helps, with or without the cache.
const CachedAccessToken = Schema.fromJsonString(
  Schema.Struct({
    accessToken: Schema.String,
    // Milliseconds since the epoch.
    expiresAt: Schema.Number,
    clientId: Schema.String,
    scope: Schema.String,
    // SHA-256 of the refresh token it was traded for, or rotated to.
    refreshToken: Schema.String,
  }),
);

// A command may run for minutes after it took the token.
const cachedTokenMarginMinutes = 5;
const cachedTokenMargin = Duration.minutes(cachedTokenMarginMinutes);

const fingerprint = (refreshToken: string): string =>
  new Bun.CryptoHasher('sha256').update(refreshToken).digest('base64url');

export type AccessTokenCache = {
  // What the keyring keeps for the account, if anything.
  readonly read: Effect.Effect<Option.Option<string>>;
  readonly write: (cached: string) => Effect.Effect<void>;
};

export const freshAccessToken = <RefreshError, StoreError>(
  stored: string,
  app: MicrosoftApp,
  credentials: {
    readonly refresh: (
      refreshToken: string,
    ) => Effect.Effect<MicrosoftTokens, RefreshError>;
    readonly store: (refreshToken: string) => Effect.Effect<void, StoreError>;
    readonly cache: AccessTokenCache;
  },
): Effect.Effect<string, RefreshError | StoreError> =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const cached = (yield* credentials.cache.read).pipe(
      Option.flatMap(Schema.decodeUnknownOption(CachedAccessToken)),
      Option.filter(
        (token) =>
          token.refreshToken === fingerprint(stored) &&
          token.clientId === app.clientId &&
          token.scope === app.scope &&
          token.expiresAt - now > Duration.toMillis(cachedTokenMargin),
      ),
    );
    if (Option.isSome(cached)) {
      return cached.value.accessToken;
    }
    const tokens = yield* credentials.refresh(stored);
    if (tokens.refreshToken !== stored) {
      yield* credentials.store(tokens.refreshToken);
    }
    if (tokens.expiresInSeconds !== undefined) {
      yield* credentials.cache.write(
        Schema.encodeSync(CachedAccessToken)({
          accessToken: tokens.accessToken,
          // Counted from before the request, so it never outlasts the token.
          expiresAt:
            now + Duration.toMillis(Duration.seconds(tokens.expiresInSeconds)),
          clientId: app.clientId,
          scope: app.scope,
          refreshToken: fingerprint(tokens.refreshToken),
        }),
      );
    }
    return tokens.accessToken;
  });
