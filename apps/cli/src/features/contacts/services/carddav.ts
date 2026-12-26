import { Effect, Result } from 'effect';
import { type DavClient, xmlBody } from '../../../shared/dav/client';
import { lastSegment } from '../../../shared/dav/collections';
import {
  discoverPrincipal,
  listCollections,
} from '../../../shared/dav/discovery';
import { createResource, replaceResource } from '../../../shared/dav/resources';
import {
  type DavResource,
  hasResourceType,
  isWritable,
  ns,
  propFailure,
  propText,
} from '../../../shared/dav/xml';
import { DavError, type DavRequestError } from '../../../shared/errors/dav';
import { ContactDataError } from '../errors/errors';
import type { AddressBook } from '../schemas/contacts';

// The vCard text of one contact, with the ETag a later change must match.
export type ContactResource = {
  readonly href: string;
  readonly etag: string | undefined;
  readonly vcard: string;
};

export const listAddressBooks = (
  client: DavClient,
): Effect.Effect<ReadonlyArray<AddressBook>, DavRequestError> =>
  Effect.gen(function* () {
    const principal = yield* discoverPrincipal(client);
    if (principal.addressBookHomes.length === 0) {
      return yield* new DavError({
        message: `The DAV server of ${client.login.account} offers no contacts (it names no addressbook-home-set)`,
      });
    }
    const collections = yield* listCollections(
      client,
      principal.addressBookHomes,
      '<d:resourcetype/><d:displayname/><card:addressbook-description/><d:current-user-privilege-set/>',
    );
    return collections
      .filter((resource) =>
        hasResourceType(resource, ns.carddav, 'addressbook'),
      )
      .map((resource) => {
        const description = propText(
          resource,
          ns.carddav,
          'addressbook-description',
        );
        const writable = isWritable(resource);
        return {
          account: client.login.account,
          href: resource.href,
          name:
            propText(resource, ns.dav, 'displayname') ??
            lastSegment(resource.href),
          ...(description === undefined ? {} : { description }),
          ...(writable === undefined ? {} : { writable }),
        };
      });
  });

const toContactResource = (
  resource: DavResource,
): Result.Result<ContactResource, ContactDataError> => {
  const vcard = propText(resource, ns.carddav, 'address-data');
  if (vcard !== undefined) {
    return Result.succeed({
      href: resource.href,
      etag: propText(resource, ns.dav, 'getetag'),
      vcard,
    });
  }
  const status = propFailure(resource, ns.carddav, 'address-data');
  return Result.fail(
    new ContactDataError({
      href: resource.href,
      message: `The server did not return the contact data of ${resource.href}${status === undefined ? '' : ` (HTTP ${status})`}`,
    }),
  );
};

// Every contact in the address book. An empty filter matches all of them
// (RFC 6352, section 10.5); searching happens locally, because servers
// differ in which text matches they support. Contacts the server could not
// return fail.
export const queryContacts = (
  client: DavClient,
  addressBookHref: string,
): Effect.Effect<
  ReadonlyArray<Result.Result<ContactResource, ContactDataError>>,
  DavRequestError
> =>
  client
    .report(
      addressBookHref,
      '1',
      xmlBody(
        'card:addressbook-query',
        '<d:prop><d:getetag/><card:address-data/></d:prop><card:filter/>',
      ),
    )
    .pipe(Effect.map((resources) => resources.map(toContactResource)));

export const fetchContact = (
  client: DavClient,
  href: string,
): Effect.Effect<ContactResource, DavRequestError> =>
  client.send({ method: 'GET', href }).pipe(
    Effect.map((reply) => ({
      href,
      etag: reply.headers.get('etag') ?? undefined,
      vcard: reply.body,
    })),
  );

const vcardContentType = 'text/vcard; charset=utf-8';

export const createContactResource = (
  client: DavClient,
  href: string,
  vcard: string,
): Effect.Effect<string | undefined, DavRequestError> =>
  createResource(client, { href, body: vcard, contentType: vcardContentType });

export const replaceContactResource = (
  client: DavClient,
  href: string,
  vcard: string,
  etag: string,
): Effect.Effect<string | undefined, DavRequestError> =>
  replaceResource(
    client,
    { href, body: vcard, contentType: vcardContentType },
    etag,
  );
