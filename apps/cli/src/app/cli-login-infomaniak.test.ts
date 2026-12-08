import { describe, expect, it } from 'bun:test';
import { Effect } from 'effect';
import { Imap } from '../features/mail/services/imap';
import { Infomaniak } from '../features/mail/services/infomaniak';
import {
  type InfomaniakFetch,
  makeInfomaniakClient,
} from '../features/mail/services/infomaniak-client';
import type { Account, MailAccount } from '../shared/accounts/account';
import { Secrets } from '../shared/accounts/secrets';
import { Dav } from '../shared/dav/dav';
import { Graph } from '../shared/graph/graph';
import { MicrosoftAuth } from '../shared/microsoft/auth';
import { loginAccounts, loginSteps } from './cli-login';

const account: Account = {
  email: 'me@ik.me',
  name: 'Me',
  mail: {
    host: 'mail.infomaniak.com',
    port: 993,
    secure: true,
    user: 'me@ik.me',
    auth: 'password',
  },
};

// Infomaniak's answer listing the mailboxes the token's user can open.
const mailboxes =
  '{"result":"success","data":[{"mailbox":{"mailbox_name":"me","mailbox_email":"me@ik.me","service_mail_id":7}}]}';

// Logs in with `token` against a fake Infomaniak API that answers with
// `status`, and records the requests and what the keyring stored.
const runLogin = async (token: string, status: number) => {
  const prompts: Array<string> = [];
  const requests: Array<string> = [];
  const stored: Array<string> = [];
  const fetch: InfomaniakFetch = (url, init) => {
    requests.push(`${init.headers.authorization} ${new URL(url).pathname}`);
    const body = url.includes('accesses')
      ? mailboxes
      : '{"result":"success","data":{}}';
    return Promise.resolve(new Response(body, { status }));
  };
  const infomaniak = {
    clientWith: (mailAccount: MailAccount, apiToken: string) =>
      makeInfomaniakClient(
        { account: mailAccount.email, token: apiToken },
        fetch,
      ),
  } as unknown as typeof Infomaniak.Service;
  const secrets = {
    setCredential: (kind: string, email: string, credential: string) =>
      Effect.sync(() => {
        stored.push(`${kind}:${email} ${credential}`);
      }),
  } as unknown as typeof Secrets.Service;
  const unused = {};
  const succeeded = await Effect.runPromise(
    loginAccounts(loginSteps([account], 'infomaniak'), (question) =>
      Effect.sync(() => {
        prompts.push(question);
        return { _tag: 'entered', value: token } as const;
      }),
    ).pipe(
      Effect.provideService(Infomaniak, infomaniak),
      Effect.provideService(Secrets, secrets),
      // The Infomaniak login needs none of the other services.
      Effect.provideService(Imap, unused as typeof Imap.Service),
      Effect.provideService(
        MicrosoftAuth,
        unused as typeof MicrosoftAuth.Service,
      ),
      Effect.provideService(Dav, unused as typeof Dav.Service),
      Effect.provideService(Graph, unused as typeof Graph.Service),
    ),
  );
  return { succeeded, prompts, requests, stored };
};

describe('loginAccounts for the Infomaniak API token', () => {
  it('finds the mailbox with the token before it stores it', async () => {
    const result = await runLogin('api-token', 200);

    expect(result.prompts).toEqual([
      'Infomaniak API token for the mail filters of me@ik.me, with the scope "mail" (create one at https://manager.infomaniak.com/v3/ng/accounts/token/list; input hidden): ',
    ]);
    expect(result.requests).toEqual([
      'Bearer api-token /1/mail_hostings/accesses/webmail',
      'Bearer api-token /1/mail_hostings/7/mailboxes/me/auth/filters',
    ]);
    expect(result.stored).toEqual(['infomaniak:me@ik.me api-token']);
    expect(result.succeeded).toBeTrue();
  });

  it('does not store a token Infomaniak rejects', async () => {
    const result = await runLogin('wrong', 401);

    expect(result.stored).toEqual([]);
    expect(result.succeeded).toBeFalse();
  });
});
