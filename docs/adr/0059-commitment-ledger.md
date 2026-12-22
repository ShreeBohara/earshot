# ADR 0059. Keep the commitment ledger as a projection of the log plus the rep's own state

## Status

Accepted (2026-12-19), with the commitment ledger of Phase 7 work package 4.

## Decision

**One row per accepted commitment, in two halves.** Each accepted commitment proposal (approved or edited, in the inbox, by an approval policy or in a batch, and still accepted once synced or failed) has exactly one row in `commitments`, keyed by its proposal (migration 0025). `rebuildProjections` writes the log's half: the text, counterpart and due date with the reviewer's edits, the evidence, the target record, the debrief and when it was said. The rep owns the other half, the status (open, kept, missed or cancelled), which only `PATCH /api/commitments/:id` writes. A rebuild never touches it: a new row starts open, and an existing row keeps what the rep set.

- A proposal that stops being accepted (the approval undone, the proposal rejected, or replaced by a correction) loses its row if the rep never changed its status. If the rep did, the row stays with `backed` false, because deleting it would delete the rep's work. Accepted again, it is backed again, its status intact.
- A correction's superseding proposal is a proposal of its own and brings its own row once accepted.
- A rebuild replays the same log to the same rows. `updated_at` is the latest of the row's own times, never the clock's.

**Whose promise it is.** `inferOwner` in `@earshot/understanding/commitments` reads the promiser from the rep's quoted words, a scanner over words with no regular expressions. First person is the rep ("I'll send", "we owe them"); a third party is the prospect ("Dana will", "their legal team owes us"). A request belongs to whoever is asked, receiving flips the owner ("they'll get the pricing" is the rep's), reported speech is decided by its inner clause, and a denied promise is skipped. With no frame in the turn or the text, the owner is the rep, `owner_source = 'assumed'`, and the ledger asks the rep to confirm it. Once the rep sets the owner (`'set'`), a rebuild never reads it again.

**Overdue is the rep's day.** A due date is the proposal's normalized calendar date, already resolved against the call's time and zone. The server computes the rep's today in the zone of their latest debrief that recorded one, else UTC. A commitment is overdue when it is open and due before today, and due this week from today through six days on. The server groups the ledger once, with that today, so nothing moves after hydration. The kept rate is kept ÷ (kept + missed) per owner over commitments due in the 90 days up to today (`KEPT_RATE_DAYS`), shown only when that is at least 3 (`KEPT_RATE_MIN`).

**The audit entry has no checkpoint.** Each change writes one `commitment.updated` entry with the old and new value, and a change to the value the row already has writes nothing. The entry joins the workspace's hash chain like any other, and the next signed checkpoint signs it with everything before it. Nothing else signs at the time of the change.

## Why

The log is what the rep said and approved, so a rebuild must be free to rewrite those fields from it, for example after an edit, a correction or a replay. Whether the rep kept a promise is never in the log, so a rebuild must never touch it. Keeping both in one row makes the ledger a single indexed read. The rule for an unbacked row decides the conflict between the two halves: a change the rep made outlives the approval it came from.

The owner decides which tab a row is in, so it needs to be right, and wrong in a way the rep can see. Reading the quote's grammar covers the commonest forms without a model call at projection time. Defaulting to the rep and marking that as assumed shows the guess to the rep instead of hiding it.

A due date is a calendar day, so whether it has passed depends on the rep's day, not the server's or the browser's. The last debrief's zone is where the rep last worked. Computing it on the server keeps the groups and counts stable from the first paint.

Checkpoints sign the writes that change the CRM or the rules for changing it: reviews, the flush, policy changes, and exports (ADR 0033). Marking a promise kept changes only the rep's own notes. Requiring the signing key would make the ledger fail closed on deployments without one, for no protection the chain doesn't already give.
