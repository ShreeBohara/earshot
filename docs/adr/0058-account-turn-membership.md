# ADR 0058. Decide which turns belong to an account by focus, then by proposal

## Status

Accepted (2026-12-19), with the account pages of Phase 7 work package 3.

## Decision

An account is a company in the CRM mirror with its deals and contacts. Its timeline, its debrief count on `/accounts` and the reader's sources on its page all use one rule (`apps/web/lib/accounts/membership.ts`):

> A turn belongs to the account when its session's focus is the company or one of its deals or contacts. A turn in a session focused elsewhere belongs only if that turn made a proposal targeting the company, its deals or its contacts.

The turn that made a proposal is the turn its evidence quotes: a field's evidence, or the words that named its record or its company. A proposal targets the record the reviewer chose, else the record the linker linked. A new record, or a record still in question, targets the company it was said with, if any. A rejected or replaced proposal targets nothing, because a wrong account is the commonest reason to reject one. A debrief recorded elsewhere shows only its member turns, under the name of the account it was recorded on.

Only the viewer's own debriefs count: the page says "your debriefs", and the reader answers from what the rep said. The CRM's records and their changes are the workspace's, as the inbox already shows them.

A deal field's value is "from your debrief" when the latest change to it is a sync write, and the viewer approved a proposal with that value after the change before it. Otherwise it was "changed in the CRM", or, with no recorded change, it is "from the CRM".

## Why

The focus is what the rep chose to talk about, so it decides most turns. A debrief about one account often names another: "ping Muhammad Hassan over at Harborview Marine". Proposals already record which record those words were about and which words said so, so they carry those turns to the other account without a second classifier. Taking every turn of every debrief that mentions an account would put unrelated turns in front of the reader and lower its precision. Taking none would hide what was said about the account.

The rule reads only the event projections and the mirror, so no migration is needed. The list's few hundred companies and an account's few thousand turns read in a handful of queries.
