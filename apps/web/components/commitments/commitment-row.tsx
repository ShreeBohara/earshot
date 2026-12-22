"use client";

import { Button } from "@earshot/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@earshot/ui/components/dropdown-menu";
import { StatePill, type StatePillState } from "@earshot/ui/components/state-pill";
import { Toolbar, ToolbarButton } from "@earshot/ui/components/toolbar";
import { cn } from "@earshot/ui/lib/utils";
import {
  ArrowLeftRightIcon,
  BanIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  EllipsisIcon,
  InfoIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import { LocalTime } from "@/components/accounts/local-time";
import { CaptureLink } from "@/components/capture/link";
import { useEvidenceInputs } from "@/components/evidence/evidence-provider";
import { PlayEvidenceButton } from "@/components/evidence/play-evidence";
import { ActionKey } from "@/components/inbox/proposal-card";
import {
  ACTION_WORDS,
  dueWords,
  LEDGER_COPY,
  OWNER_WORDS,
  STATUS_WORDS,
} from "@/lib/commitments/copy";
import { isOverdue } from "@/lib/commitments/groups";
import type {
  CommitmentOwner,
  CommitmentStatus,
  HeardWords,
  LedgerCommitment,
} from "@/lib/commitments/types";
import { type PlayableSpan, spanState } from "@/lib/evidence/state";

/** What a row asks of the page. */
export interface CommitmentRowActions {
  readonly setStatus: (id: string, status: CommitmentStatus) => void;
  readonly setOwner: (id: string, owner: CommitmentOwner) => void;
  /** Focus arrived in the row some other way (Tab, a click): it's the active row now. */
  readonly focused: (id: string) => void;
  /** Base UI's menu returns focus to its trigger; the page says when focus has moved on instead. */
  readonly menuFinalFocus: () => boolean;
}

/** Each status's pill: a label and a shape, never color alone. */
const STATUS_PILLS: Readonly<Record<Exclude<CommitmentStatus, "open">, StatePillState>> = {
  kept: "synced",
  missed: "failed",
  cancelled: "neutral",
};

/** The due date: absolute in a <time>, and how far off it is; or that it has none. Inline. */
export function DueLine({
  dueDate,
  today,
  overdue,
  id,
  className,
}: {
  dueDate: string | null;
  today: string;
  overdue: boolean;
  id?: string;
  className?: string;
}) {
  if (dueDate === null) {
    return (
      <span
        id={id}
        className={cn("text-muted-foreground text-sm", className)}
        data-slot="commitment-due"
      >
        No due date
      </span>
    );
  }
  const { absolute, relative } = dueWords(dueDate, today);
  return (
    <span
      id={id}
      className={cn("text-sm", overdue ? "text-state-failed-text" : "text-foreground", className)}
      data-slot="commitment-due"
      data-overdue={overdue || undefined}
    >
      Due <time dateTime={dueDate}>{absolute}</time>, {relative}
    </span>
  );
}

/** The quote with its words marked inside the whole turn. */
function TurnWithQuote({ heard }: { heard: HeardWords }) {
  const [start, end] = heard.span;
  return (
    <>
      {heard.turn.slice(0, start)}
      <mark className="rounded-sm bg-state-proposed-bg px-0.5 text-state-proposed-text">
        {heard.turn.slice(start, end)}
      </mark>
      {heard.turn.slice(end)}
    </>
  );
}

/**
 * The rep's words a commitment rests on, as the inbox's cards quote them: the promise's quote,
 * with a play button when this device holds its clip; and, behind a disclosure, the whole turn
 * with the quote marked and when it was said.
 */
export function HeardLine({
  commitment,
  play,
}: {
  commitment: Pick<LedgerCommitment, "heard" | "saidAt">;
  play: PlayableSpan | null;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const { heard } = commitment;
  if (!heard) {
    return (
      <p className="text-muted-foreground text-xs" data-slot="commitment-heard">
        {LEDGER_COPY.noTurn} Said <LocalTime iso={commitment.saidAt} format="dayTime" />.
      </p>
    );
  }
  const quote = heard.turn.slice(heard.span[0], heard.span[1]);
  return (
    <div className="flex flex-col items-start gap-1.5" data-slot="commitment-heard">
      <p className="text-pretty font-mono text-muted-foreground text-xs">
        <span className="sr-only">Heard: </span>“{quote}”
        {play ? <PlayEvidenceButton span={play} /> : null}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-expanded={open}
        aria-controls={panelId}
        className="-ms-2 text-muted-foreground"
        onClick={() => setOpen((was) => !was)}
        data-slot="commitment-heard-toggle"
      >
        <ChevronRightIcon
          aria-hidden="true"
          className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")}
        />
        {open ? LEDGER_COPY.heardHide : LEDGER_COPY.heardShow}
      </Button>
      <div id={panelId} hidden={!open} className="w-full">
        {open ? (
          <figure className="flex flex-col gap-1 border-s-2 ps-3 text-xs">
            <blockquote className="text-pretty font-mono text-muted-foreground">
              <TurnWithQuote heard={heard} />
            </blockquote>
            <figcaption className="text-muted-foreground">
              Said <LocalTime iso={commitment.saidAt} format="dayTime" />
            </figcaption>
          </figure>
        ) : null}
      </div>
    </div>
  );
}

/** The promise's quote as this device can play it, or null. */
function usePlayable(commitment: LedgerCommitment): PlayableSpan | null {
  const inputs = useEvidenceInputs({ ...commitment.session, recordedHere: false });
  const audioMs = commitment.heard?.audioMs ?? null;
  return useMemo(() => {
    if (!inputs || !audioMs) return null;
    const state = spanState(inputs, audioMs);
    return state.kind === "playable"
      ? {
          key: `${commitment.proposalId}:text`,
          sessionId: commitment.session.sessionId,
          audioMs,
          seconds: state.seconds,
        }
      : null;
  }, [inputs, audioMs, commitment.proposalId, commitment.session.sessionId]);
}

/** Owner assumed: the words didn't say who promised; the rep confirms it or moves it. */
function AssumedOwner({ onOwner }: { onOwner: (owner: CommitmentOwner) => void }) {
  const hintId = useId();
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-dashed px-3 py-2 text-xs"
      data-slot="assumed-owner"
    >
      <p id={hintId} className="flex min-w-0 flex-1 basis-56 items-start gap-1.5">
        <CircleHelpIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span>
          <span className="font-medium">{LEDGER_COPY.assumed}.</span> {LEDGER_COPY.assumedHint}
        </span>
      </p>
      <div className="flex gap-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-describedby={hintId}
          onClick={() => onOwner("rep")}
          className="max-sm:h-8 max-sm:px-3"
        >
          {LEDGER_COPY.confirmMine}
        </Button>
        <Button
          type="button"
          size="xs"
          variant="outline"
          aria-describedby={hintId}
          onClick={() => onOwner("prospect")}
          className="max-sm:h-8 max-sm:px-3"
        >
          {LEDGER_COPY.confirmTheirs}
        </Button>
      </div>
    </div>
  );
}

/** A Toolbar button with the row's look: small, and taller under 640 px for thumbs. */
function RowButton({
  children,
  variant = "outline",
  keyName,
  shortcuts,
  onClick,
  slot,
}: {
  children: ReactNode;
  variant?: "default" | "outline";
  keyName?: string;
  shortcuts: boolean;
  onClick: () => void;
  slot: string;
}) {
  return (
    <ToolbarButton
      render={<Button size="sm" variant={variant} className="max-sm:h-9 max-sm:px-3" />}
      aria-keyshortcuts={keyName && shortcuts ? keyName : undefined}
      onClick={onClick}
      data-slot={slot}
    >
      {children}
      {keyName ? <ActionKey shortcuts={shortcuts}>{keyName}</ActionKey> : null}
    </ToolbarButton>
  );
}

/**
 * One commitment (Phase 7 WP4): the promise, whose it is, its account and counterpart, when it's
 * due (absolute and from today, in the rep's zone), the words it rests on, and its actions: Mark
 * kept, Missed, and Cancel while it's open, Reopen once it's done, and moving it between Mine and
 * Theirs. The row holds roving focus (`active`): j and k move it, x and m act on it, from the
 * page's list. Its actions are one toolbar: one tab stop, arrows between buttons.
 */
export function CommitmentRow({
  commitment,
  today,
  active,
  shortcuts,
  actions,
  register,
  showAccount = true,
  play: shownPlay,
}: {
  commitment: LedgerCommitment;
  today: string;
  /** In the tab order: the row holding roving focus, else the list's first. */
  active: boolean;
  /** Whether single-key shortcuts are on (Settings → Review): the buttons show their keys. */
  shortcuts: boolean;
  actions: CommitmentRowActions;
  register: (id: string, element: HTMLElement | null) => void;
  /** The account's link; off where the page is the account's. */
  showAccount?: boolean;
  /** What this device can play, where a story says so; otherwise read from the evidence hub. */
  play?: PlayableSpan | null;
}) {
  const id = useId();
  const titleId = `${id}-title`;
  const dueId = `${id}-due`;
  const c = commitment;
  const open = c.status === "open";
  const overdue = isOverdue(c, today);
  const heardPlay = usePlayable(c);
  const play = shownPlay === undefined ? heardPlay : shownPlay;
  const other: CommitmentOwner = c.owner === "rep" ? "prospect" : "rep";
  return (
    <article
      ref={(element) => register(c.id, element)}
      data-commitment-row=""
      data-commitment-id={c.id}
      data-status={c.status}
      data-owner={c.owner}
      tabIndex={active ? 0 : -1}
      onFocus={() => actions.focused(c.id)}
      aria-labelledby={titleId}
      aria-describedby={dueId}
      className="flex scroll-mt-24 scroll-mb-36 flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground outline-none focus-visible:focus-ring"
    >
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <h3 id={titleId} className="min-w-0 flex-1 basis-48 text-pretty font-medium text-sm">
          {c.text}
        </h3>
        {open ? (
          overdue ? (
            <StatePill state="failed">Overdue</StatePill>
          ) : null
        ) : (
          <StatePill state={STATUS_PILLS[c.status]}>{STATUS_WORDS[c.status]}</StatePill>
        )}
      </header>

      <div className="flex flex-col gap-1">
        <DueLine id={dueId} dueDate={c.dueDate} today={today} overdue={overdue} />
        <p
          className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs"
          data-slot="commitment-meta"
        >
          <span data-slot="commitment-owner">
            <span className="sr-only">Whose: </span>
            {OWNER_WORDS[c.owner]}
          </span>
          {showAccount && c.account ? (
            <>
              <span aria-hidden="true">·</span>
              <CaptureLink
                href={`/accounts/${c.account.id}`}
                className="inline-flex min-h-6 items-center rounded-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:focus-ring"
                data-slot="commitment-account"
              >
                {c.account.name}
              </CaptureLink>
            </>
          ) : null}
          {c.counterpart ? (
            <>
              <span aria-hidden="true">·</span>
              <span data-slot="commitment-counterpart">with {c.counterpart}</span>
            </>
          ) : null}
        </p>
      </div>

      {c.ownerSource === "assumed" && open ? (
        <AssumedOwner onOwner={(owner) => actions.setOwner(c.id, owner)} />
      ) : null}

      <HeardLine commitment={c} play={play} />

      {c.backed ? null : (
        <p
          className="flex items-start gap-1.5 text-muted-foreground text-xs"
          data-slot="commitment-unbacked"
        >
          <InfoIcon aria-hidden="true" className="mt-px size-3.5 shrink-0" />
          {LEDGER_COPY.unbacked}
        </p>
      )}

      <Toolbar aria-label={`Actions: ${c.text}`} className="pt-1">
        {open ? (
          <>
            <RowButton
              variant="default"
              keyName="X"
              shortcuts={shortcuts}
              onClick={() => actions.setStatus(c.id, "kept")}
              slot="commitment-kept"
            >
              <CheckIcon aria-hidden="true" data-icon="inline-start" />
              {ACTION_WORDS.kept}
            </RowButton>
            <RowButton
              keyName="M"
              shortcuts={shortcuts}
              onClick={() => actions.setStatus(c.id, "missed")}
              slot="commitment-missed"
            >
              <XIcon aria-hidden="true" data-icon="inline-start" />
              {ACTION_WORDS.missed}
            </RowButton>
            <RowButton
              shortcuts={shortcuts}
              onClick={() => actions.setStatus(c.id, "cancelled")}
              slot="commitment-cancelled"
            >
              <BanIcon aria-hidden="true" data-icon="inline-start" />
              {ACTION_WORDS.cancelled}
            </RowButton>
          </>
        ) : (
          <RowButton
            shortcuts={shortcuts}
            onClick={() => actions.setStatus(c.id, "open")}
            slot="commitment-reopen"
          >
            <RotateCcwIcon aria-hidden="true" data-icon="inline-start" />
            {ACTION_WORDS.open}
          </RowButton>
        )}
        <DropdownMenu>
          <ToolbarButton
            render={
              <DropdownMenuTrigger
                render={<Button size="sm" variant="ghost" className="max-sm:h-9 max-sm:px-3" />}
              />
            }
          >
            <EllipsisIcon aria-hidden="true" data-icon="inline-start" />
            {LEDGER_COPY.more}
          </ToolbarButton>
          <DropdownMenuContent align="start" finalFocus={actions.menuFinalFocus}>
            <DropdownMenuItem onClick={() => actions.setOwner(c.id, other)}>
              <ArrowLeftRightIcon aria-hidden="true" />
              {other === "prospect" ? LEDGER_COPY.moveToTheirs : LEDGER_COPY.moveToMine}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </Toolbar>
    </article>
  );
}
