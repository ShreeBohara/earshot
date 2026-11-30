# ADR-0046 · Show the CRM write at review time

## Context

A rep can approve a proposal before the CRM job starts. Some failed jobs have already created a record. A lost response can leave the outcome unknown. The review needs to show where the write went and which action is safe.

## Decision

The inbox and sealed capture tray read the current review, its job and the folded sync events under the signed-in rep’s session and workspace. They show the undo window, delivery progress, returned CRM record links, confirmed partial writes and uncertain delivery. The demo CRM returns local record IDs. A visible page refreshes active sessions approximately every three seconds and stops after they settle. A conflict that reopens a focused row returns keyboard focus to its card. The static pilot uses its existing local review sink.

A reviewer may open **Preview the write** before a single approval. The browser reserves a review ID for the selected decision, edits, record and observed values. The server folds that prospective review into a copy of the sealed log, resolves its destination and mapping and uses the outbox planner and adapter’s redacted request renderer. The same review ID produces the same record markers on acceptance. The renderer receives connection metadata only. A live capture can preview once its sealed log reaches Postgres.

The receipt hashes the outbox plan digest, decision inputs and rendered requests. A previewed acceptance repeats the calculation against the actual job inside the transaction that writes the review, audit and job. A changed input rolls the transaction back and asks for a fresh preview. A matching plan digest is pinned to the job and checked again by the outbox before dispatch. A rep who approves directly still uses the ordinary one-key path. The post-approval view renders the current job by its ID and reports when the approved plan is unavailable.

A same-origin retry accepts the observed attempt number. The server resolves the job’s tenant, session owner, current review, failure and attempt limit, then hands its existing job ID and next attempt to the runner. The runner verifies the claim. Landed and uncertain writes keep their original markers. Reopen is available only while no write is in flight or known or suspected to have landed. After a moved-value conflict the card shows the value seen at approval, the current CRM value and the proposal, with the existing Keep mine, Keep the CRM’s and Edit actions.

## Verification

The inbox Chromium tests use the zero-setup PGlite demo for preview, approval, the undo window and saved delivery. A separate browser fixture exercises partial and uncertain outcomes, links and keyboard retry with synthetic CRM data. The runner test creates a real failed job in PGlite, checks ownership, origin and attempt guards, then retries the original job. Accessibility checks exercise both color themes and reduced motion.
