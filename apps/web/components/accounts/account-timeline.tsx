"use client";

import { Button } from "@earshot/ui/components/button";
import { StatePill } from "@earshot/ui/components/state-pill";
import { cn } from "@earshot/ui/lib/utils";
import { DatabaseIcon, LoaderCircleIcon } from "lucide-react";
import { useId } from "react";
import {
  ACCOUNT_COPY,
  changeWords,
  ELSEWHERE_NOTE,
  elsewhereTitle,
  fieldWords,
  proposalWords,
  reviewState,
  valueWords,
} from "@/lib/accounts/copy";
import type {
  TimelineChange,
  TimelineDebrief,
  TimelineItem,
  TimelineProposal,
} from "@/lib/accounts/types";
import { LocalTime } from "./local-time";

/** The element a citation scrolls to: one turn. */
export function turnElementId(turnId: string): string {
  return `turn-${turnId}`;
}

/** The element "Load older" moves focus to: one item. */
export function itemElementId(item: TimelineItem): string {
  return item.kind === "debrief" ? `debrief-${item.debrief.sessionId}` : `change-${item.change.id}`;
}

const DECIDED_STYLES = {
  approved: "border-state-synced-border bg-state-synced-bg",
  pending: "border-state-proposed-border",
  rejected: "border-border text-muted-foreground",
  replaced: "border-border text-muted-foreground",
} as const;

/** A proposal a turn made, inline: what, its fields, and its review, approved ones set apart. */
function ProposalRow({ proposal }: { proposal: TimelineProposal }) {
  const review = reviewState(proposal.status);
  const fields = proposal.fields
    .map((field) => `${fieldWords(field.name)}: ${valueWords(field.name, field.value)}`)
    .join(" · ");
  return (
    <li
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md border-s-2 px-3 py-1.5 text-sm",
        DECIDED_STYLES[review.decided],
      )}
      data-slot="timeline-proposal"
      data-decided={review.decided}
    >
      <span className="font-medium">{proposalWords(proposal.type, proposal.record)}</span>
      {fields ? (
        <span
          className={cn("min-w-0 break-words", review.decided === "rejected" && "line-through")}
        >
          {fields}
        </span>
      ) : null}
      <StatePill state={review.state} className="ms-auto">
        {review.label}
      </StatePill>
    </li>
  );
}

/** One debrief: when, its recap's headline, and its turns about the account. */
function DebriefEntry({
  debrief,
  highlighted,
}: {
  debrief: TimelineDebrief;
  highlighted: string | null;
}) {
  const id = useId();
  const title = debrief.focused ? (debrief.headline ?? "Debrief") : elsewhereTitle(debrief.focus);
  return (
    <article
      id={`debrief-${debrief.sessionId}`}
      tabIndex={-1}
      aria-labelledby={id}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground outline-none focus-visible:focus-ring"
      data-slot="timeline-debrief"
      data-session-id={debrief.sessionId}
    >
      <h3 id={id} className="flex flex-col gap-0.5">
        <span className="font-normal text-muted-foreground text-xs">
          <LocalTime iso={debrief.startedAt} format="dayTime" />
          <span className="sr-only">:</span>
        </span>
        <span className="text-pretty font-medium text-base">{title}</span>
      </h3>
      {debrief.focused ? null : <p className="text-muted-foreground text-xs">{ELSEWHERE_NOTE}</p>}
      <ol className="flex flex-col gap-1">
        {debrief.turns.map((turn) => (
          <li
            key={turn.id}
            id={turnElementId(turn.id)}
            tabIndex={-1}
            className="-mx-2 flex flex-col gap-1.5 rounded-lg px-2 py-2 outline-none ring-state-proposed-border transition-colors duration-200 focus-visible:focus-ring motion-reduce:transition-none data-[highlighted=true]:bg-state-proposed-bg data-[highlighted=true]:ring-1"
            data-slot="timeline-turn"
            data-highlighted={highlighted === turn.id ? "true" : undefined}
          >
            <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
              <span className="shrink-0 text-muted-foreground text-xs tabular-nums sm:w-24 sm:pt-0.5">
                <LocalTime iso={turn.recordedAt} format="clock" />
              </span>
              <p className="min-w-0 break-words text-sm leading-relaxed">{turn.text}</p>
            </div>
            {turn.proposals.length > 0 ? (
              <ul className="flex flex-col gap-1.5 sm:ps-27">
                {turn.proposals.map((proposal) => (
                  <ProposalRow key={proposal.proposalId} proposal={proposal} />
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ol>
    </article>
  );
}

/** A change in the CRM to one of the account's records, between the debriefs. */
function ChangeEntry({ change }: { change: TimelineChange }) {
  const arrival = change.field === "name" && change.old === null;
  return (
    <div
      id={`change-${change.id}`}
      tabIndex={-1}
      className="flex gap-3 rounded-xl border border-dashed px-4 py-3 text-sm outline-none focus-visible:focus-ring"
      data-slot="timeline-change"
      data-provenance={change.provenance.kind}
    >
      <DatabaseIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="break-words">
          {arrival ? null : (
            <>
              <span className="font-medium">{change.entityName}</span>
              <span aria-hidden="true"> · </span>
              <span className="sr-only">: </span>
            </>
          )}
          {changeWords(change)}
        </p>
        <p className="text-muted-foreground text-xs">
          <LocalTime iso={change.changedAt} format="dayTime" />
          <span aria-hidden="true"> · </span>
          <span className="sr-only">, </span>
          {change.provenance.kind === "debrief" ? (
            <>
              from your debrief on <LocalTime iso={change.provenance.debriefAt} format="day" />
            </>
          ) : (
            "changed in the CRM"
          )}
        </p>
      </div>
    </div>
  );
}

export interface AccountTimelineSectionProps {
  readonly items: readonly TimelineItem[];
  /** The turn a citation last showed, if any. */
  readonly highlighted: string | null;
  /** Whether older debriefs remain. */
  readonly hasOlder: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadOlder: () => void;
}

/**
 * The account's timeline (Phase 7 WP3): its debriefs newest first, each with its date, its
 * recap's headline, and its turns, every turn with the proposals it made and their review
 * (approved ones in green, set apart from pending and rejected ones); the CRM's changes to the
 * account's records between them by time; and "Load older". A cited turn is highlighted.
 */
export function AccountTimelineSection({
  items,
  highlighted,
  hasOlder,
  loading,
  error,
  onLoadOlder,
}: AccountTimelineSectionProps) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4" data-slot="account-timeline">
      <h2 id={id} className="font-medium text-base">
        {ACCOUNT_COPY.timeline}
      </h2>
      {items.length === 0 && !hasOlder ? (
        <p className="rounded-xl border border-dashed p-6 text-muted-foreground text-sm">
          {ACCOUNT_COPY.timelineEmpty}
        </p>
      ) : (
        <ol aria-labelledby={id} className="flex flex-col gap-4">
          {items.map((item) => (
            <li key={itemElementId(item)}>
              {item.kind === "debrief" ? (
                <DebriefEntry debrief={item.debrief} highlighted={highlighted} />
              ) : (
                <ChangeEntry change={item.change} />
              )}
            </li>
          ))}
        </ol>
      )}
      {hasOlder ? (
        <div className="flex flex-col items-start gap-2">
          <Button
            variant="outline"
            size="sm"
            aria-disabled={loading || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (!loading) onLoadOlder();
            }}
          >
            {loading ? (
              <LoaderCircleIcon
                aria-hidden="true"
                data-icon="inline-start"
                className="motion-safe:animate-spin"
              />
            ) : null}
            {loading ? ACCOUNT_COPY.loadingOlder : ACCOUNT_COPY.loadOlder}
          </Button>
          <p role="alert" className="min-h-5 text-sm text-state-failed-text">
            {error ?? ""}
          </p>
        </div>
      ) : null}
    </section>
  );
}
