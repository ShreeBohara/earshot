# ADR 0080. Contacts and deals name their company in the copy

## Status

Accepted (2026-12-23). It amends ADR-0044, ADR-0045 and ADR-0049.

## Context

Earshot keeps a copy of the CRM's companies, contacts and deals. An account page finds its people and deals in it by one value on each contact and deal, `companyId`: the company's own id in that CRM. The linker finds names inside an account the same way, and so do the hints for the speech engine.

Records from Twenty had that value. Records from HubSpot and Attio didn't. So a connected account's page showed no people and no deals, and a name couldn't be matched within the account. No test noticed: the shared checks for adapters never asked for the link, and our stand-in for HubSpot answered more than HubSpot does.

## Decision

- **Every adapter says which company a contact or a deal belongs to:** its id in that CRM, or null when there's none. The shared checks fail an adapter that leaves it out.
- **HubSpot: ask for a page's links together.** [Search](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm) answers a record's properties and never its associations. So each page of changes is followed by one [batch read of associations](https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide) for its contacts and one for its deals.
- **One company for each record.** A HubSpot record can have many companies, and one of them can be [marked as primary](https://developers.hubspot.com/docs/api-reference/latest/crm/associations/associate-records/guide). That's the one. If none is marked, it's the lowest id, so that every read gives the same answer.
- **A link HubSpot couldn't read is never recorded as "no company", and never holds up the others.** HubSpot answers a record without a company as an error, in a 207. Its documentation doesn't name that error. Two projects that read the same endpoint both found `crm.associations.NO_ASSOCIATIONS_FOUND`, with the record's id beside it ([Onyx](https://github.com/onyx-dot-app/onyx/pull/16356), [Lakeflow](https://github.com/databrickslabs/lakeflow-community-connectors/pull/324)). Only that one counts as "no company". With any other error, or with no answer for a record, the record comes without a word about its company, and the copy keeps what it knows. A record that was deleted a moment ago answers with such an error, so stopping there would have stopped the account.
- **Attio: read the link with the record.** A person's `company` and a deal's `associated_company` come with the record's other values, as [record references](https://docs.attio.com/rest-api/attribute-types/attribute-types-record-reference).
- **An account that's already connected gets its links by itself.** HubSpot's cursor has a new version. A cursor of any other version starts over, so the next check reads every record once more. That holds for a later version too, which is what this release finds when a newer one is taken back. Attio is read in full each time anyway.
- **Starting to read a value isn't a change in the CRM.** When a check finds a value the copy never held for a record it already knows, the copy takes it and its history stays as it is. An account page's timeline also leaves the link out: it's an id, and says nothing to a person.
- **The stand-ins are as strict as the documentation.** HubSpot's search answers only the properties that were asked for, never an association. It refuses more than 200 records a page, a page past 10,000 results, a request over 3,000 characters, too many filters, and a second sort. Associations come from their own endpoint, in pages, with the primary company marked. Attio's records carry their company as a reference.

## Considered

- **`associations.company` as a search filter.** HubSpot allows it, but it takes a search for each company.
- **Reading records one by one with `?associations=companies`.** That's one call for each record, where two calls cover a page of 100.
- **HubSpot's own properties for the primary company.** They'd save the two calls. The API reference doesn't describe them, and a record whose companies aren't marked would seem to have none.

## Consequences

- A page of up to 100 records from HubSpot takes up to two calls more.
- HubSpot doesn't always move a record's modified date when only a link changes ([Fivetran's notes](https://fivetran.com/docs/connectors/applications/hubspot/troubleshooting/association-table-data-discrepancies)). The copy then keeps the old company until something else on the record changes.
- Earshot itself makes a new HubSpot contact and its link in two steps. If the link comes more than five minutes after the contact, the copy can miss it for the same reason.
- Attio tells no time for a value that was removed. A person who leaves a company without joining another keeps the old one in the copy. A record whose newest value was removed looks older than its copy, so nothing about it is taken, its company included, until something newer is set.
- All three need the records to be read in full now and then. That belongs to the work on bigger accounts, which comes next.
- A record with several companies is on one account page only.

## Tests

- The shared checks in `packages/crm/src/conformance`, for every adapter, and `packages/crm/test/conformance-mutations.test.ts`, which shows that they catch an adapter that loses the link.
- `packages/crm/test/hubspot/links.test.ts` and `packages/crm/test/attio/links.test.ts`: the choice among several companies, links in several pages, a link that couldn't be read, and a cursor of another version.
- `apps/web/test/crm-company-links.test.ts`: from a connected account without links to its people and deals on the account page, with nothing made up in the history or the timeline.

Nothing here has run against a real HubSpot or Attio account yet.
