"use client";

import { Button } from "@earshot/ui/components/button";
import {
  answerTimeline,
  isTimelineInstant,
  type TimelineSource,
  timelineAt,
} from "@earshot/understanding/timeline";
import { useRef, useState } from "react";
import { AskModelButton, ModelAnswer, ModelPicker, useModelReader } from "./model-reader";

const control =
  "mt-1 block min-h-10 w-full rounded-lg border bg-background px-3 py-2 text-base focus-visible:focus-ring";
const panel = "grid content-start gap-4 rounded-xl border bg-card p-5 sm:p-6";
const title = "font-semibold text-lg";

function readSources(raw: unknown): TimelineSource[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && "sources" in raw
      ? raw.sources
      : null;
  if (!Array.isArray(rows))
    throw Error("Choose an array of sources or an object containing a sources array.");
  const ids = new Set<string>();
  return rows.map((row, i) => {
    for (const field of ["id", "accountId", "sessionId", "utteranceId", "recordedAt", "text"]) {
      if (typeof row?.[field] !== "string" || !row[field].trim())
        throw Error(`Source ${i + 1} needs a nonempty ${field}.`);
    }
    if (!isTimelineInstant(row.recordedAt))
      throw Error(`Source ${i + 1} needs a valid ISO UTC timestamp ending in Z, with seconds.`);
    if (ids.has(row.id)) throw Error(`Source ${i + 1} repeats a source ID.`);
    ids.add(row.id);
    const { id, accountId, sessionId, utteranceId, recordedAt, text } = row;
    return { id, accountId, sessionId, utteranceId, recordedAt, text };
  });
}

function latest(sources: TimelineSource[]) {
  // The picker supports milliseconds. Round its initial upper bound up to include every source.
  const time = sources.reduce((max, { recordedAt }) => {
    const tail = recordedAt.slice(23, -1);
    const ceiling = Date.parse(recordedAt) + (/[1-9]/.test(tail) ? 1 : 0);
    return Math.max(max, ceiling);
  }, -Infinity);
  return Number.isFinite(time) ? new Date(time).toISOString().slice(0, -1) : "";
}

function Explorer({ sources, scripted }: { sources: TimelineSource[]; scripted: boolean }) {
  const accounts = [...new Set(sources.map((row) => row.accountId))].sort();
  const [accountId, setAccount] = useState(accounts[0] ?? "");
  const [cutoff, setCutoff] = useState(() => latest(sources));
  const [prompt, setPrompt] = useState("");
  const [result, setResult] = useState<ReturnType<typeof answerTimeline> | null>(null);
  // datetime-local supplies a wall time. Its visible label explicitly names UTC.
  const asOf = cutoff ? `${cutoff.length === 16 ? `${cutoff}:00` : cutoff}Z` : "";
  const rows = asOf ? timelineAt(sources, accountId, asOf) : [];
  const rowNumbers = new Map(rows.map((row, i) => [row.id, i + 1]));
  const model = useModelReader(scripted);
  const ready = Boolean(prompt.trim() && asOf && accountId);

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="text-sm font-medium">
          Account
          <select
            className={control}
            value={accountId}
            onChange={(e) => {
              setAccount(e.target.value);
              setResult(null);
              model.reset();
            }}
          >
            {accounts.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Include evidence through (UTC)
          <input
            className={control}
            type="datetime-local"
            step="0.001"
            value={cutoff}
            onChange={(e) => {
              setCutoff(e.target.value);
              setResult(null);
              model.reset();
            }}
          />
        </label>
      </div>
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className={panel} aria-labelledby="ask-title">
          <h2 className={title} id="ask-title">
            {accountId ? `Ask about ${accountId}` : "Ask about this account"}
          </h2>
          <form
            className="grid gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              if (asOf && prompt.trim())
                setResult(answerTimeline(sources, { accountId, asOf, prompt: prompt.trim() }));
            }}
          >
            <label className="text-sm font-medium">
              Question
              <textarea
                className={control}
                rows={3}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  setResult(null);
                  model.reset();
                }}
              />
            </label>
            <ModelPicker reader={model} />
            <div className="flex flex-wrap gap-3">
              <AskModelButton
                reader={model}
                ready={ready}
                question={{ sources, accountId, asOf, question: prompt.trim(), rows }}
              />
              <Button type="submit" variant="outline" disabled={!ready}>
                Find answer
              </Button>
            </div>
            <p className="text-muted-foreground text-sm">
              The model’s answer must quote the turns it cites, or Earshot shows nothing. Find
              answer is the rule-based reader: no key, no model.
            </p>
          </form>
          <ModelAnswer reader={model} />
          <div aria-live="polite">
            {result && (
              <div className="grid gap-3 border-t pt-4">
                <h3 className="font-medium">Answer</h3>
                <p className="break-words">
                  {result.answer ??
                    "I couldn’t establish an answer from the evidence available by this time."}
                </p>
                {result.citations.length > 0 && (
                  <ul className="flex flex-wrap gap-3" aria-label="Cited sources">
                    {result.citations.map((id) => (
                      <li key={id}>
                        <a
                          className="text-primary underline focus-visible:focus-ring"
                          href={`#source-${rowNumbers.get(id)}`}
                        >
                          Source {rowNumbers.get(id)}
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </section>
        <section className={panel} aria-labelledby="evidence-title">
          <h2 className={title} id="evidence-title">
            Transcript evidence{" "}
            <span className="font-normal text-muted-foreground">({rows.length})</span>
          </h2>
          {rows.length ? (
            <ol className="grid gap-5">
              {rows.map((row, i) => (
                <li
                  key={row.id}
                  id={`source-${i + 1}`}
                  tabIndex={-1}
                  className="grid scroll-mt-4 gap-2 rounded-md border-l-2 border-state-proposed-border p-3 target:bg-state-proposed-bg focus-visible:focus-ring"
                >
                  <div className="text-sm font-medium">
                    Source {i + 1} ·{" "}
                    <time dateTime={row.recordedAt}>
                      {row.recordedAt.replace("T", " ").replace(/(?:\.000)?Z$/, " UTC")}
                    </time>
                  </div>
                  <blockquote className="whitespace-pre-wrap break-words leading-relaxed">
                    {row.text}
                  </blockquote>
                  <details className="min-w-0 text-xs text-muted-foreground">
                    <summary className="w-fit cursor-pointer rounded-sm focus-visible:focus-ring">
                      Source details
                    </summary>
                    <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
                      <dt>Source ID</dt>
                      <dd className="break-all font-mono">{row.id}</dd>
                      <dt>Session</dt>
                      <dd className="break-all font-mono">{row.sessionId}</dd>
                      <dt>Utterance</dt>
                      <dd className="break-all font-mono">{row.utteranceId}</dd>
                    </dl>
                  </details>
                </li>
              ))}
            </ol>
          ) : (
            <p>
              {!accounts.length
                ? "This file contains no transcript sources."
                : !asOf
                  ? "Choose a cutoff to see evidence."
                  : "No evidence for this account at or before the cutoff."}
            </p>
          )}
        </section>
      </div>
    </>
  );
}

export function AccountTimeline({
  seed,
  scripted = false,
}: {
  seed: TimelineSource[];
  /** Offer the offline scripted model too (development only; `?model=scripted`). */
  scripted?: boolean;
}) {
  const [sources, setSources] = useState(seed);
  const [name, setName] = useState("Synthetic transcripts");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  async function openFile(file: File) {
    const current = ++request.current;
    setLoading(true);
    setError("");
    setName(file.name);
    setSources([]);
    setRevision(current);
    try {
      if (file.size > 1024 * 1024) throw Error("Choose a JSON file of 1 MiB or less.");
      const parsed = readSources(JSON.parse(await file.text()));
      if (current === request.current) setSources(parsed);
    } catch (problem) {
      if (current === request.current)
        setError(
          problem instanceof SyntaxError
            ? "This file contains invalid JSON."
            : problem instanceof Error
              ? problem.message
              : "Could not read this file.",
        );
    } finally {
      if (current === request.current) setLoading(false);
    }
  }
  return (
    <main className="mx-auto grid max-w-6xl gap-7 px-4 py-10 sm:px-8">
      <header className="grid gap-2">
        <h1 className="font-serif text-4xl tracking-tight">Account timeline</h1>
        <p className="text-muted-foreground">
          Explore what an account’s transcripts supported at a point in time.
        </p>
      </header>
      <div className="grid gap-2 border-y py-4">
        <label className="text-sm font-medium">
          Open local source JSON
          <input
            className="mt-2 block max-w-full text-sm file:mr-3 file:rounded-md file:border file:px-3 file:py-1.5"
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void openFile(file);
            }}
          />
        </label>
        <p className="text-muted-foreground text-sm">
          Current source · {name}. Files are read in this browser. Use ISO timestamps ending in Z.
        </p>
        {revision > 0 && (
          <Button
            className="justify-self-start"
            variant="outline"
            onClick={() => {
              setRevision(++request.current);
              setSources(seed);
              setName("Synthetic transcripts");
              setError("");
              setLoading(false);
            }}
          >
            Restore synthetic transcripts
          </Button>
        )}
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : loading ? (
        <p role="status">Reading transcripts…</p>
      ) : (
        <Explorer key={revision} sources={sources} scripted={scripted} />
      )}
    </main>
  );
}
