import { Layer } from 'effect';
import { Imap } from '../features/mail/services/imap';
import { Infomaniak } from '../features/mail/services/infomaniak';
import { MailRules } from '../features/mail/services/mail-rules';
import { Sieve } from '../features/mail/services/sieve';
import { AccountConfig } from '../shared/accounts/config';
import { Secrets } from '../shared/accounts/secrets';
import { Dav } from '../shared/dav/dav';
import { Graph } from '../shared/graph/graph';
import { MicrosoftAuth } from '../shared/microsoft/auth';

// Everything a command may need. The services that reach a server connect
// lazily, so commands that only read the config never touch the network.
export const appLayer = Layer.mergeAll(
  AccountConfig.layer,
  Secrets.layer,
  MicrosoftAuth.layer,
  Imap.layer,
  Sieve.layer,
  MailRules.layer,
  Infomaniak.layer,
  Dav.layer,
  Graph.layer,
);
