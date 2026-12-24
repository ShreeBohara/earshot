"use client";

// The model reader on /local/timeline (Phase 7 WP1; ADR 0057): asks the chosen model on this
// device's saved key, through `answerOnDevice` (the browser-direct path: one endpoint per
// provider, no cookies, no referrer), and shows the checked answer beside each citation's quoted
// words and its turn's time, or that Earshot can't find it. The key is read for the one question
// and never kept. `?model=scripted` adds an offline test double that needs no key (development
// only, like the capture screen's fake mode).
import type { StoredKeyMeta } from "@earshot/keys";
import { Badge } from "@earshot/ui/components/badge";
import { Button } from "@earshot/ui/components/button";
import type { TimelineSource } from "@earshot/understanding/timeline";
import { LoaderCircleIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { browserDeviceKeys } from "@/lib/capture/keys";
import {
  type ModelAnswerView,
  type ModelChoice,
  modelAnswerView,
  modelChoices,
  SCRIPTED_MODEL,
} from "@/lib/timeline/model-reader";
import { useKeysPerson } from "../keys/saved-keys-provider";

export interface ModelQuestion {
  readonly sources: readonly TimelineSource[];
  readonly accountId: string;
  /** The account's name, which the prompt says (else its id). The account pages pass it. */
  readonly accountName?: string;
  readonly asOf: string;
  readonly question: string;
  /** The evidence list, to number citations as it does. */
  readonly rows: readonly TimelineSource[];
  /** What an abstention says, if not `NOT_FOUND` (the account pages: "your debriefs"). */
  readonly notFound?: string;
}

type Keys =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly list: readonly StoredKeyMeta[] }
  | { readonly status: "unavailable" };

type Asked =
  | { readonly status: "pending"; readonly label: string }
  | { readonly status: "done"; readonly view: ModelAnswerView };

/** The scripted model's stand-in key: it never leaves the page. */
const SCRIPTED_KEY = "scripted.placeholder-model-key";

export function useModelReader(scripted: boolean) {
  const person = useKeysPerson();
  const device = useMemo(() => browserDeviceKeys(person), [person]);
  const [keys, setKeys] = useState<Keys>({ status: "loading" });
  const [selected, setSelected] = useState("");
  const [asked, setAsked] = useState<Asked | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    device.list().then(
      (list) => live && setKeys({ status: "ready", list }),
      () => live && setKeys({ status: "unavailable" }),
    );
    return () => {
      live = false;
      request.current?.abort();
    };
  }, [device]);

  const choices = modelChoices(keys.status === "ready" ? keys.list : [], scripted);
  const choice: ModelChoice | undefined =
    choices.find((item) => item.value === selected) ?? choices[0];

  /** Forgets the answer, and cancels a question still out: the inputs it answered changed. */
  function reset() {
    request.current?.abort();
    request.current = null;
    setAsked(null);
  }

  async function ask(question: ModelQuestion) {
    if (!choice || asked?.status === "pending") return;
    reset();
    const abort = new AbortController();
    request.current = abort;
    setAsked({ status: "pending", label: choice.label });
    let view: ModelAnswerView;
    try {
      const { answerOnDevice } = await import("@earshot/agent/memory");
      let fetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis);
      let key = () => device.reveal(choice.provider, choice.keyLabel ?? "");
      if (process.env.NODE_ENV === "development" && choice.value === SCRIPTED_MODEL) {
        const { scriptedMemoryFetch } = await import("@earshot/agent/testing/device");
        fetch = scriptedMemoryFetch({ provider: choice.provider }) as typeof globalThis.fetch;
        key = async () => SCRIPTED_KEY;
      }
      const result = await answerOnDevice({
        sources: question.sources,
        accountId: question.accountId,
        accountName: question.accountName,
        asOf: question.asOf,
        question: question.question,
        provider: choice.provider,
        model: choice.model,
        key,
        fetch,
        signal: abort.signal,
      });
      view = modelAnswerView(result, question.rows, question.notFound);
    } catch (problem) {
      view = {
        kind: "failed",
        text:
          problem instanceof RangeError
            ? "Ask a question of 2,000 characters or fewer."
            : "The model couldn’t answer.",
        meta: "",
      };
    }
    if (request.current !== abort) return;
    request.current = null;
    setAsked({ status: "done", view });
  }

  return { keys, choices, choice, select: setSelected, asked, ask, reset };
}

export type ModelReader = ReturnType<typeof useModelReader>;

const control =
  "mt-1 block min-h-10 w-full rounded-lg border bg-background px-3 py-2 text-base focus-visible:focus-ring";

/** The model picker, or why there's none. */
export function ModelPicker({ reader }: { reader: ModelReader }) {
  if (reader.keys.status === "loading" && reader.choices.length === 0) {
    return <p className="min-h-10 text-muted-foreground text-sm">Reading this device’s keys…</p>;
  }
  if (reader.choices.length === 0) {
    return (
      <p className="min-h-10 text-muted-foreground text-sm">
        {reader.keys.status === "unavailable"
          ? "This browser can’t read the keys saved on this device."
          : "No model key on this device."}{" "}
        <a
          className="inline-flex min-h-6 items-center text-primary underline focus-visible:focus-ring"
          href="/settings/keys"
        >
          Add one in Settings → Keys
        </a>{" "}
        to ask a model. Find answer needs no key.
      </p>
    );
  }
  return (
    <label className="text-sm font-medium">
      Model
      <select
        className={control}
        value={reader.choice?.value ?? ""}
        onChange={(e) => {
          reader.select(e.target.value);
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
  );
}

/** The button that asks the model. It stays focusable while a question is out. */
export function AskModelButton({
  reader,
  question,
  ready,
}: {
  reader: ModelReader;
  question: ModelQuestion;
  ready: boolean;
}) {
  const pending = reader.asked?.status === "pending";
  return (
    <Button
      type="button"
      disabled={!ready || !reader.choice}
      aria-disabled={pending || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (!pending) void reader.ask(question);
      }}
    >
      Ask the model
    </Button>
  );
}

/** The model's answer, announced when it arrives; a one-line status while it's out. */
export function ModelAnswer({ reader }: { reader: ModelReader }) {
  const asked = reader.asked;
  return (
    <div aria-live="polite" aria-busy={asked?.status === "pending"} className="min-h-6">
      {asked?.status === "pending" && (
        <p className="flex min-h-6 items-center gap-2 text-muted-foreground text-sm">
          <LoaderCircleIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
          Asking {asked.label}…
        </p>
      )}
      {asked?.status === "done" && <AnswerView view={asked.view} />}
    </div>
  );
}

function AnswerView({ view }: { view: ModelAnswerView }) {
  return (
    <section className="grid gap-3 border-t pt-4" aria-labelledby="model-answer-title">
      <h3 className="font-medium" id="model-answer-title">
        Model answer
      </h3>
      {view.kind === "failed" ? (
        <p className="break-words text-state-failed-text">{view.text}</p>
      ) : (
        <p className="break-words">{view.text}</p>
      )}
      {view.kind === "answered" && view.derived && (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
          <Badge variant="proposed">Derived</Badge>
          Computed from the quoted figures: no turn states it.
        </p>
      )}
      {view.kind === "answered" && view.citations.length > 0 && (
        <ol className="grid gap-3" aria-label="Quoted evidence">
          {view.citations.map((citation) => (
            <li
              key={citation.sourceId}
              className="grid gap-1 rounded-md border-l-2 border-state-proposed-border p-3"
            >
              <p className="break-words leading-relaxed">“{citation.quote}”</p>
              <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground text-sm">
                <time dateTime={citation.recordedAt}>{citation.when}</time>
                {citation.number !== null && (
                  <>
                    <span aria-hidden>·</span>
                    <a
                      className="inline-flex min-h-6 items-center text-primary underline focus-visible:focus-ring"
                      href={`#source-${citation.number}`}
                    >
                      Source {citation.number}
                    </a>
                  </>
                )}
              </p>
            </li>
          ))}
        </ol>
      )}
      {view.meta && <p className="text-muted-foreground text-xs">{view.meta}</p>}
    </section>
  );
}
