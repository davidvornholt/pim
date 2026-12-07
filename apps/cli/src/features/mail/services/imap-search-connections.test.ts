import { describe, expect, it } from 'bun:test';
import { Effect, Fiber } from 'effect';
import type { ImapFlow } from 'imapflow';
import { ImapError } from '../errors/errors';
import { type OpenConnection, searchMailboxes } from './imap-search';
import { fakeClient, listedFolder, message } from './imap-search.fixture';

const folderCount = 12;
// One more connection for each five folders after the first.
const expectedExtraConnections = 2;
const folderPaths = Array.from(
  { length: folderCount },
  (_, index) => `Folder ${index + 1}`,
);
const folders = folderPaths.map((path) => listedFolder(path));
const messages = new Map(
  folderPaths.map((path, index) => [
    path,
    [
      message(
        1,
        `2026-07-${String(index + 1).padStart(2, '0')}T08:00:00Z`,
        `<${index + 1}@example.com>`,
      ),
    ],
  ]),
);
const newestFirst = folderPaths.toReversed();
const options = { scope: 'all', query: 'mail', limit: 20 } as const;

const lockedFolders = (events: ReadonlyArray<string>) =>
  events
    .filter((event) => event.startsWith('lock:'))
    .map((event) => event.slice('lock:'.length));

const searchedFolders = (
  hits: ReadonlyArray<{ readonly hit: { readonly folder: string } }>,
) => hits.map(({ hit: { folder } }) => folder);

describe('searchMailboxes over several connections', () => {
  it('spreads the folders over extra connections and closes them', async () => {
    const primaryEvents: Array<string> = [];
    const extraEvents: Array<Array<string>> = [];
    let closed = 0;
    const openConnection: OpenConnection = Effect.acquireRelease(
      Effect.sync(() => {
        const events: Array<string> = [];
        extraEvents.push(events);
        return fakeClient(folders, messages, events);
      }),
      () =>
        Effect.sync(() => {
          closed += 1;
        }),
    );
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, primaryEvents),
        options,
        false,
        openConnection,
      ),
    );
    expect(searchedFolders(hits)).toEqual(newestFirst);
    expect(extraEvents).toHaveLength(expectedExtraConnections);
    expect(closed).toBe(expectedExtraConnections);
    const byPath = (left: string, right: string) => left.localeCompare(right);
    expect(
      [primaryEvents, ...extraEvents].flatMap(lockedFolders).toSorted(byPath),
    ).toEqual(folderPaths.toSorted(byPath));
    expect(primaryEvents[0]).toBe('list');
  });

  it('searches every folder itself when no other connection opens', async () => {
    const events: Array<string> = [];
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, events),
        options,
        false,
        Effect.fail(new ImapError({ message: 'too many connections' })),
      ),
    );
    expect(searchedFolders(hits)).toEqual(newestFirst);
    expect(lockedFolders(events)).toEqual(folderPaths);
  });

  it('stops opening connections once the folders run out', async () => {
    const events: Array<string> = [];
    let closed = 0;
    // Acquired at once, like a new client, then never finishes logging in.
    const stalledConnection: OpenConnection = Effect.acquireRelease(
      Effect.sync(() => fakeClient(folders, messages, [])),
      () =>
        Effect.sync(() => {
          closed += 1;
        }),
    ).pipe(Effect.tap(() => Effect.never as Effect.Effect<ImapFlow>));
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, events),
        options,
        false,
        stalledConnection,
      ),
    );
    expect(searchedFolders(hits)).toEqual(newestFirst);
    expect(lockedFolders(events)).toEqual(folderPaths);
    expect(closed).toBe(expectedExtraConnections);
  });

  it('fails the search when a folder fails on an extra connection', async () => {
    const openConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      client.search = (() => Promise.resolve(false)) as ImapFlow['search'];
      return client;
    });
    const error = await Effect.runPromise(
      Effect.flip(
        searchMailboxes(
          fakeClient(folders, messages, []),
          options,
          false,
          openConnection,
        ),
      ),
    );
    expect(error).toMatchObject({ _tag: 'ImapError' });
    expect(error.message).toEndWith('failed: the server rejected the search.');
  });
});

describe('searchMailboxes when interrupted', () => {
  it('closes an extra connection that waits for a mailbox', async () => {
    let extra: { closes: number } | undefined;
    const waitingConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      const state = { closes: 0 };
      extra = state;
      let reject: (error: Error) => void = () => undefined;
      client.getMailboxLock = (() =>
        new Promise((_resolve, rejectLock) => {
          reject = rejectLock;
        })) as ImapFlow['getMailboxLock'];
      client.close = () => {
        state.closes += 1;
        reject(new Error('connection closed'));
      };
      return client;
    });
    const program = Effect.gen(function* () {
      const search = yield* Effect.forkChild(
        searchMailboxes(
          fakeClient(folders, messages, []),
          options,
          false,
          waitingConnection,
        ),
      );
      // Let the first connection search every other folder.
      yield* Effect.yieldNow;
      yield* Effect.sleep('10 millis');
      yield* Fiber.interrupt(search);
    });
    await Effect.runPromise(program);
    expect(extra?.closes).toBe(1);
  });
});
