import { Context, Effect, Layer, Ref } from 'effect';
import type { ImapFlow } from 'imapflow';
import {
  hasMail,
  type MailAccount,
  mailAccount,
} from '../../../shared/accounts/account';
import { AccountConfig } from '../../../shared/accounts/config';
import { Secrets } from '../../../shared/accounts/secrets';
import { MicrosoftAuth } from '../../../shared/microsoft/auth';
import type { MailError } from '../errors/errors';
import type {
  AttachmentContent,
  CalendarMessage,
  CalendarReplyDraft,
  DraftHandle,
  DraftInput,
  DraftLocation,
  MarkMessagesResult,
  MessageBatch,
  MessageHandle,
  MoveDestination,
  MoveMessagesResult,
  ReadMessage,
  SearchOptions,
  SearchOptionsInput,
  SearchResult,
  TagDraftsInput,
  TagDraftsResult,
  UpdateDraftInput,
} from '../schemas/mail';
import { searchAccounts } from './account-search';
import { readAttachment } from './attachment';
import { readCalendarMessage } from './calendar-part';
import {
  removeDraft,
  replaceDraft,
  writeCalendarReply,
  writeDraft,
} from './draft';
import { tagDrafts } from './draft-tags';
import {
  closeClient,
  connectClient,
  type ImapLogin,
  makeClient,
  openConnection,
  retireClient,
  type WarmClient,
  withClientSearchDeadline,
} from './imap-client';
import { listFolders, readMessage } from './imap-ops';
import { searchMailboxes } from './imap-search';
import { makeWarmClientCache } from './imap-warm-cache';
import { imapApp, imapLoginFor } from './login';
import { markMessages, moveMessages } from './message-changes';
import { skipsUnsubscribed } from './search-folders';

export const searchWithDedicatedClient = <Client extends WarmClient, Result>(
  account: string,
  createClient: () => Client,
  activate: (client: Client) => Effect.Effect<void, MailError>,
  search: (client: Client) => Effect.Effect<Result, MailError>,
) => {
  const client = createClient();
  return withClientSearchDeadline(
    account,
    client,
    (candidate) =>
      activate(candidate).pipe(
        Effect.andThen(Effect.suspend(() => search(candidate))),
      ),
    retireClient(client),
  );
};

// One cached connection per account, so a command that touches an account
// several times (such as a reply draft that reads its source first) logs in
// once. A search may open more for its own use. The scope finalizer closes
// the cached ones.
const makeConnections = Effect.gen(function* () {
  const config = yield* AccountConfig;
  const secrets = yield* Secrets;
  const microsoft = yield* MicrosoftAuth;
  const credentials = {
    get: (email: string) => secrets.getCredential('mail', email),
    store: (email: string, credential: string) =>
      secrets.setCredential('mail', email, credential),
    refresh: (email: string, refreshToken: string) =>
      microsoft.refresh(imapApp, email, refreshToken),
    cache: (email: string) => ({
      read: secrets.getCachedToken('mail', email),
      write: (cached: string) => secrets.setCachedToken('mail', email, cached),
    }),
  } as const;
  const getMailAccount = (email: string) =>
    config.getAccount(email).pipe(Effect.flatMap(mailAccount));
  // One login per account and command, so the connections a search adds
  // reuse it instead of trading the Microsoft refresh token again.
  const logins = yield* Ref.make<
    ReadonlyMap<string, Effect.Effect<ImapLogin, MailError>>
  >(new Map());
  const loginFor = (email: string) =>
    Effect.gen(function* () {
      const created = yield* Effect.cached(
        getMailAccount(email).pipe(
          Effect.flatMap((account) => imapLoginFor(account, credentials)),
        ),
      );
      const login = yield* Ref.modify(logins, (map) => {
        const existing = map.get(email);
        return existing === undefined
          ? [created, new Map(map).set(email, created)]
          : [existing, map];
      });
      return yield* login;
    });
  // A failed connection may have been refused the cached access token, such
  // as one a wrong clock took for unexpired, so the next command trades the
  // refresh token again.
  const forgetCachedToken = (account: MailAccount) =>
    account.mail.auth === 'microsoft'
      ? secrets.setCachedToken('mail', account.email, '')
      : Effect.void;
  const connect = (client: ImapFlow, account: MailAccount) =>
    connectClient(client, account).pipe(
      Effect.tapError(() => forgetCachedToken(account)),
    );
  const extraConnection = (account: MailAccount, login: ImapLogin) =>
    openConnection(account, login).pipe(
      Effect.tapError(() => forgetCachedToken(account)),
    );
  const { clientFor, closeAll } = yield* makeWarmClientCache((email: string) =>
    Effect.gen(function* () {
      const account = yield* getMailAccount(email);
      const login = yield* loginFor(email);
      const client = makeClient(account, login);
      yield* connect(client, account);
      return client;
    }),
  );
  const searchMailbox = (email: string, options: SearchOptions) =>
    Effect.gen(function* () {
      const account = yield* getMailAccount(email);
      const client = yield* clientFor(email);
      const login = yield* loginFor(email);
      return yield* searchMailboxes(
        client,
        options,
        skipsUnsubscribed(account),
        extraConnection(account, login),
      );
    });
  const searchMailboxWithinDeadline = (email: string, options: SearchOptions) =>
    Effect.gen(function* () {
      const account = yield* getMailAccount(email);
      const login = yield* loginFor(email);
      return yield* searchWithDedicatedClient(
        email,
        () => makeClient(account, login),
        (candidate) => connect(candidate, account),
        (candidate) =>
          searchMailboxes(
            candidate,
            options,
            skipsUnsubscribed(account),
            extraConnection(account, login),
          ),
      );
    });
  const withClient = <A>(
    email: string,
    use: (client: ImapFlow) => Effect.Effect<A, MailError>,
  ) => clientFor(email).pipe(Effect.flatMap(use));
  yield* Effect.addFinalizer(() => closeAll);
  return {
    config,
    getMailAccount,
    clientFor,
    withClient,
    searchMailbox,
    searchMailboxWithinDeadline,
  } as const;
});

export const makeImap = Effect.gen(function* () {
  const {
    config,
    getMailAccount,
    clientFor,
    withClient,
    searchMailbox,
    searchMailboxWithinDeadline,
  } = yield* makeConnections;
  return {
    verify: (email: string) => clientFor(email).pipe(Effect.asVoid),
    verifyLogin: (
      email: string,
      login: ImapLogin,
    ): Effect.Effect<void, MailError> =>
      Effect.gen(function* () {
        const account = yield* getMailAccount(email);
        const client = makeClient(account, login);
        yield* Effect.acquireUseRelease(
          Effect.succeed(client),
          (candidate) => connectClient(candidate, account),
          closeClient,
        );
      }),
    listFolders: (email: string) =>
      clientFor(email).pipe(Effect.flatMap(listFolders)),
    search: (
      email: string | undefined,
      options: SearchOptionsInput,
    ): Effect.Effect<SearchResult, MailError> =>
      searchAccounts({
        accounts: config.accounts
          .filter(hasMail)
          .map((configured) => configured.email),
        account: email,
        options,
        validateAccount: getMailAccount,
        searchMailbox,
        searchMailboxWithinDeadline,
      }),
    read: (
      email: string,
      handle: MessageHandle,
    ): Effect.Effect<ReadMessage, MailError> =>
      withClient(email, (client) => readMessage(client, handle)),
    readAttachment: (
      email: string,
      handle: MessageHandle,
      part: string,
    ): Effect.Effect<AttachmentContent, MailError> =>
      withClient(email, (client) => readAttachment(client, handle, part)),
    readCalendar: (
      email: string,
      handle: MessageHandle,
    ): Effect.Effect<CalendarMessage, MailError> =>
      withClient(email, (client) => readCalendarMessage(client, email, handle)),
    moveMessages: (
      batch: MessageBatch,
      destination: MoveDestination,
    ): Effect.Effect<MoveMessagesResult, MailError> =>
      withClient(batch.account, (client) =>
        moveMessages(client, batch, destination),
      ),
    markMessages: (
      batch: MessageBatch,
      read: boolean,
    ): Effect.Effect<MarkMessagesResult, MailError> =>
      withClient(batch.account, (client) => markMessages(client, batch, read)),
    saveCalendarReply: (
      draft: CalendarReplyDraft,
    ): Effect.Effect<DraftLocation, MailError> =>
      Effect.gen(function* () {
        const account = yield* config.getAccount(draft.account);
        const client = yield* clientFor(draft.account);
        return yield* writeCalendarReply(client, account, draft);
      }),
    saveDraft: (input: DraftInput): Effect.Effect<DraftLocation, MailError> =>
      Effect.gen(function* () {
        const account = yield* config.getAccount(input.account);
        const client = yield* clientFor(input.account);
        return yield* writeDraft(client, account, input);
      }),
    updateDraft: (
      input: UpdateDraftInput,
    ): Effect.Effect<DraftLocation, MailError> =>
      Effect.gen(function* () {
        const account = yield* config.getAccount(input.account);
        const client = yield* clientFor(input.account);
        return yield* replaceDraft(client, account, input);
      }),
    tagDrafts: (
      input: TagDraftsInput,
    ): Effect.Effect<TagDraftsResult, MailError> =>
      withClient(input.account, (client) => tagDrafts(client, input)),
    deleteDraft: (handle: DraftHandle): Effect.Effect<void, MailError> =>
      withClient(handle.account, (client) => removeDraft(client, handle)),
  } as const;
});

export class Imap extends Context.Service<
  Imap,
  Effect.Success<typeof makeImap>
>()('mail/Imap') {
  static readonly layer = Layer.effect(Imap, makeImap).pipe(
    Layer.provide([AccountConfig.layer, Secrets.layer, MicrosoftAuth.layer]),
  );
}
