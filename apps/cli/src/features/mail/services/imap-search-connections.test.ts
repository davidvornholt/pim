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
const byPath = (left: string, right: string) => left.localeCompare(right);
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
});

describe('searchMailboxes when an extra connection fails', () => {
  it('gives a folder back to the first connection when an extra one breaks', async () => {
    const primaryEvents: Array<string> = [];
    const brokenConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      client.getMailboxLock = (() =>
        Promise.reject(
          new Error('Connection not available'),
        )) as ImapFlow['getMailboxLock'];
      return client;
    });
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, primaryEvents),
        options,
        false,
        brokenConnection,
      ),
    );
    expect(searchedFolders(hits)).toEqual(newestFirst);
    expect(lockedFolders(primaryEvents).toSorted(byPath)).toEqual(
      folderPaths.toSorted(byPath),
    );
  });

  it('searches a folder given back after the first connection ran out', async () => {
    // Fails only after the first connection has searched every other folder.
    const lateBreakingConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      client.getMailboxLock = (() =>
        Bun.sleep(20).then(() =>
          Promise.reject(new Error('Connection not available')),
        )) as ImapFlow['getMailboxLock'];
      return client;
    });
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, []),
        options,
        false,
        lateBreakingConnection,
      ),
    );
    expect(searchedFolders(hits)).toEqual(newestFirst);
  });

  it('lets extra connections use the folders the first one listed', async () => {
    const listedByExtras: Array<number> = [];
    const openConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      const lock = client.getMailboxLock.bind(client);
      client.getMailboxLock = ((path: string) => {
        listedByExtras.push(
          (client as unknown as { folders: Map<string, unknown> }).folders.size,
        );
        return lock(path);
      }) as ImapFlow['getMailboxLock'];
      return client;
    });
    await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, []),
        options,
        false,
        openConnection,
      ),
    );
    expect(listedByExtras.length).toBeGreaterThan(0);
    expect(new Set(listedByExtras)).toEqual(new Set([folderCount]));
  });
});

describe('searchMailboxes when the server rejects a search', () => {
  it('searches a folder again when only an extra connection rejects it', async () => {
    let rejected = 0;
    const rejectingConnection: OpenConnection = Effect.sync(() => {
      const client = fakeClient(folders, messages, []);
      client.search = (() => {
        rejected += 1;
        return Promise.resolve(false);
      }) as ImapFlow['search'];
      return client;
    });
    const hits = await Effect.runPromise(
      searchMailboxes(
        fakeClient(folders, messages, []),
        options,
        false,
        rejectingConnection,
      ),
    );
    expect(rejected).toBeGreaterThan(0);
    expect(searchedFolders(hits)).toEqual(newestFirst);
  });

  it('fails the search when the server rejects a folder on every connection', async () => {
    const rejectingFolder3 = (events: Array<string>) => {
      const client = fakeClient(folders, messages, events);
      const search = client.search.bind(client);
      const lock = client.getMailboxLock.bind(client);
      let selected = '';
      client.getMailboxLock = ((path: string) => {
        selected = path;
        return lock(path);
      }) as ImapFlow['getMailboxLock'];
      client.search = ((query) =>
        selected === 'Folder 3'
          ? Promise.resolve(false)
          : search(query)) as ImapFlow['search'];
      return client;
    };
    const error = await Effect.runPromise(
      Effect.flip(
        searchMailboxes(
          rejectingFolder3([]),
          options,
          false,
          Effect.sync(() => rejectingFolder3([])),
        ),
      ),
    );
    expect(error).toMatchObject({ _tag: 'ImapError' });
    expect(error.message).toBe(
      'search Folder 3 failed: the server rejected the search.',
    );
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
