"use client";

import { Badge } from "@earshot/ui/components/badge";
import { Button } from "@earshot/ui/components/button";
import { Input } from "@earshot/ui/components/input";
import { Kbd } from "@earshot/ui/components/kbd";
import { cn } from "@earshot/ui/lib/utils";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { LoaderCircleIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import { CaptureLink as Link } from "@/components/capture/link";
import { useShortcutsSetting } from "@/components/inbox/use-shortcuts-setting";
import { type ModelReader, useModelReader } from "@/components/timeline/model-reader";
import { ACCOUNT_COPY, NOT_IN_DEBRIEFS } from "@/lib/accounts/copy";
import type { ModelAnswerView } from "@/lib/timeline/model-reader";
import { LocalTime } from "./local-time";
import { useSlashShortcut } from "./use-slash";

/** The most a question may hold: the reader's own limit. */
const MAX_QUESTION = 2_000;

/**
 * An answer as the account page shows it: the model's words, or that Earshot can't find it in
 * your debriefs; a derived answer says so; and each cited turn's quoted words, its time, and a
 * button that shows the turn in the timeline.
 */
export function AccountAnswer({
  view,
  onShow,
}: {
  view: ModelAnswerView;
  onShow: (turnId: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-3" data-slot="account-answer" data-kind={view.kind}>
      <p
        className={cn(
          "break-words",
          view.kind === "failed" && "text-state-failed-text",
          view.kind === "abstained" && "text-muted-foreground",
        )}
      >
        {view.text}
      </p>
      {view.kind === "answered" && view.derived ? (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
          <Badge variant="proposed">Derived</Badge>
          {ACCOUNT_COPY.derived}
        </p>
      ) : null}
      {view.kind === "answered" && view.citations.length > 0 ? (
        <ol className="flex flex-col gap-2" aria-label="Quoted turns">
          {view.citations.map((citation, index) => (
            <li
              key={citation.sourceId}
              className="flex flex-col gap-1 rounded-lg border-state-proposed-border border-s-2 bg-muted/50 px-3 py-2"
              data-slot="citation"
            >
              <blockquote
                id={`${id}-quote-${index}`}
                className="break-words text-sm leading-relaxed"
              >
                “{citation.quote}”
              </blockquote>
              <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-xs">
                {citation.recordedAt ? (
                  <LocalTime iso={citation.recordedAt} format="dayTime" />
                ) : null}
                <span aria-hidden="true">·</span>
                <Button
                  variant="link"
                  size="xs"
                  className="h-6 px-0"
                  aria-describedby={`${id}-quote-${index}`}
                  onClick={() => onShow(citation.sourceId)}
                >
                  {ACCOUNT_COPY.showTurn}
                </Button>
              </p>
            </li>
          ))}
        </ol>
      ) : null}
      {view.meta ? <p className="text-muted-foreground text-xs">{view.meta}</p> : null}
    </div>
  );
}

/** The panel's body before a question: where the keys stand, or the form. */
function AskForm({ reader, onAsk }: { reader: ModelReader; onAsk: (question: string) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [shortcuts] = useShortcutsSetting();
  const [question, setQuestion] = useState("");
  const pending = reader.asked?.status === "pending";
  useSlashShortcut(input, shortcuts);
  const trimmed = question.trim();
  return (
    <form
      className="flex min-h-28 flex-col gap-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed && !pending) onAsk(trimmed);
      }}
    >
      <label htmlFor={`${id}-question`} className="font-medium text-sm">
        {ACCOUNT_COPY.askLabel}
      </label>
      <div className="flex gap-2">
        <Input
          ref={input}
          id={`${id}-question`}
          value={question}
          onChange={(event) => {
            setQuestion(event.target.value);
          }}
          maxLength={MAX_QUESTION}
          aria-describedby={`${id}-hint`}
          aria-keyshortcuts={shortcuts ? "/" : undefined}
          autoComplete="off"
          enterKeyHint="send"
          className="h-10 min-w-0 flex-1"
        />
        <Button
          type="submit"
          className="h-10 shrink-0 px-4 aria-disabled:opacity-50"
          aria-disabled={pending || !trimmed || undefined}
        >
          {ACCOUNT_COPY.askButton}
        </Button>
      </div>
      <p id={`${id}-hint`} className="text-muted-foreground text-xs">
        {ACCOUNT_COPY.askHint}
        {shortcuts ? (
          <>
            {" "}
            Press <Kbd>/</Kbd> to jump here.
          </>
        ) : null}
      </p>
      {reader.choices.length > 1 ? (
        <label className="mt-1 flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          Model
          <select
            className="min-h-8 rounded-md border bg-background px-2 text-foreground text-sm outline-none focus-visible:focus-ring"
            value={reader.choice?.value ?? ""}
            onChange={(event) => {
              reader.select(event.target.value);
              reader.reset();
            }}
          >
            {reader.choices.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </select>
        </label>
      ) : reader.choice ? (
        <p className="text-muted-foreground text-xs">Answers with {reader.choice.label}.</p>
      ) : null}
    </form>
  );
}

/** Where the keys stand when there's no form: being read, unreadable, or none saved. */
function NoForm({ reader }: { reader: ModelReader }) {
  return (
    <p
      className="flex min-h-28 items-center rounded-lg border border-dashed px-4 py-3 text-muted-foreground text-sm"
      data-slot="ask-no-key"
    >
      {reader.keys.status === "loading" ? (
        ACCOUNT_COPY.readingKeys
      ) : (
        <span>
          {reader.keys.status === "unavailable" ? `${ACCOUNT_COPY.keysUnavailable} ` : null}
          Add a model key in{" "}
          <Link
            href="/settings/keys"
            className="inline-flex min-h-6 items-center rounded-sm font-medium text-foreground underline underline-offset-4 outline-none focus-visible:focus-ring"
          >
            {ACCOUNT_COPY.noKeyLink}
          </Link>{" "}
          to ask questions about this account.
        </span>
      )}
    </p>
  );
}

export interface AccountAskProps {
  readonly accountId: string;
  readonly accountName: string;
  /** Every turn in the account, oldest first. */
  readonly sources: readonly TimelineSource[];
  readonly asOf: string;
  /** Whether to offer the offline scripted model (`?model=scripted`, development only). */
  readonly scripted: boolean;
  /** Shows a cited turn in the timeline. */
  readonly onShow: (turnId: string) => void;
}

/**
 * "Ask about this account" (Phase 7 WP3): a question about the account, answered by the WP1
 * reader (ADR 0057) on this device's saved key, as of now, from the account's turns only. The
 * answer lives in the page: nothing is stored. With no key on this device, a line says where to
 * add one, and there's no input to type into.
 */
export function AccountAsk({
  accountId,
  accountName,
  sources,
  asOf,
  scripted,
  onShow,
}: AccountAskProps) {
  const id = useId();
  const reader = useModelReader(scripted);
  const asked = reader.asked;
  // The question the answer below answers: the box may hold the next one by then.
  const [question, setQuestion] = useState("");
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="flex flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground"
      data-slot="account-ask"
    >
      <h2 id={`${id}-title`} className="font-medium text-base">
        {ACCOUNT_COPY.ask}
      </h2>
      {reader.choices.length > 0 ? (
        <AskForm
          reader={reader}
          onAsk={(text) => {
            setQuestion(text);
            void reader.ask({
              sources,
              rows: sources,
              accountId,
              accountName,
              asOf,
              question: text,
              notFound: NOT_IN_DEBRIEFS,
            });
          }}
        />
      ) : (
        <NoForm reader={reader} />
      )}
      <div aria-live="polite" aria-busy={asked?.status === "pending"} data-slot="ask-result">
        {asked?.status === "pending" ? (
          <p className="flex min-h-6 items-center gap-2 text-muted-foreground text-sm">
            <LoaderCircleIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
            Asking {asked.label}…
          </p>
        ) : null}
        {asked?.status === "done" ? (
          <section aria-labelledby={`${id}-answer`} className="flex flex-col gap-2 border-t pt-3">
            <h3 id={`${id}-answer`} className="text-muted-foreground text-xs">
              Answer to <q className="break-words">{question}</q>
            </h3>
            <AccountAnswer view={asked.view} onShow={onShow} />
          </section>
        ) : null}
      </div>
    </section>
  );
}
