"use client";

import type { ExternalRef } from "@earshot/core";
import { Button } from "@earshot/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { canRetry } from "@/lib/inbox/delivery";
import type { SessionItem } from "@/lib/inbox/groups";
import { fetchPreview, Requests } from "./write-preview";

function RecordLinks({ records }: { records: readonly ExternalRef[] }) {
  return (
    <ul className="grid gap-1">
      {records.map((r, i) => {
        let href: string | undefined;
        if (r.url) {
          try {
            const url = new URL(r.url);
            if (
              (url.protocol === "https:" || url.protocol === "http:") &&
              !url.username &&
              !url.password
            )
              href = url.href;
          } catch {
            /* Malformed legacy URL. Keep its record id. */
          }
        }
        const name = `${r.object} · ${r.id}`;
        return (
          <li key={`${i}-${r.object}-${r.id}`} className="wrap-anywhere text-xs">
            {href ? (
              <a
                className="inline-flex min-h-6 items-center rounded-sm underline underline-offset-4 outline-none focus-visible:focus-ring"
                href={href}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open {name}
                <span className="sr-only"> (new tab)</span>
              </a>
            ) : (
              name
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function SyncStatus({
  item,
  onRefresh,
}: {
  item: SessionItem;
  onRefresh: () => Promise<void>;
}) {
  const p = item.proposal;
  const s = p.sync?.reviewId === p.review?.reviewId ? p.sync : null;
  const job = p.delivery?.reviewId === p.review?.reviewId ? p.delivery?.job : undefined;
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof fetchPreview>>>(null);
  const [show, setShow] = useState(false);
  const [requested, setRequested] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const latest = useRef(onRefresh);
  useEffect(() => {
    latest.current = onRefresh;
  });
  useEffect(() => {
    if (requested === null || s?.state !== "failed" || s.attempt !== requested) return;
    const poll = window.setInterval(() => {
      if (document.visibilityState === "visible") void latest.current();
    }, 2500);
    const timeout = window.setTimeout(() => {
      setRequested(null);
      setMessage(
        "The job still reports its previous attempt. Retry can safely request the same next attempt.",
      );
    }, 30000);
    return () => {
      window.clearInterval(poll);
      window.clearTimeout(timeout);
    };
  }, [requested, s?.state, s?.attempt]);
  if (!p.review?.syncEligibleAt) return null;
  const jobId = job?.id ?? s?.jobId;
  const state = s?.state ?? job?.state;
  const failure = s?.state === "failed" ? s.error : null;
  const unknown = failure?.code === "delivery_unknown";
  const partial = Boolean(failure?.landed.length);
  const label =
    state === "synced"
      ? "Synced"
      : state === "syncing"
        ? "Syncing…"
        : state === "failed"
          ? unknown
            ? "Delivery unknown"
            : partial
              ? "Partially synced"
              : "Didn’t sync"
          : state === "pending"
            ? "Waiting to sync"
            : state === "canceled"
              ? "Sync canceled"
              : job === null
                ? "No sync job for this approval"
                : "Waiting for the session’s sync status";
  const records =
    s?.state === "synced" ? s.records.map((record) => record.ref) : (failure?.landed ?? []);
  async function retry(button: HTMLElement) {
    if (!s || !jobId || requested === s.attempt) return;
    button.closest<HTMLElement>("[data-slot=reviewed]")?.focus();
    setRequested(s.attempt);
    setMessage("Requesting retry…");
    try {
      const response = await fetch(`/api/sessions/${item.sessionId}/sync/${jobId}/retry`, {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ attempt: s.attempt }),
      });
      if (!response.ok) throw new Error();
      setMessage("Retry requested for this job.");
      await onRefresh();
    } catch {
      setMessage("Earshot couldn’t confirm the retry. Check its status and try again.");
      setRequested(null);
    }
  }

  return (
    <div className="grid min-w-0 basis-full gap-2 border-t pt-2 text-sm" data-slot="sync-status">
      <p className="font-medium">{label}</p>
      {unknown && (
        <p>
          The CRM may have applied the last write. Retry checks the same job and its original record
          IDs.
        </p>
      )}
      {partial && (
        <p>
          {records.length} {records.length === 1 ? "write was" : "writes were"} confirmed before
          sync stopped.
        </p>
      )}
      {failure && !unknown && (
        <p className="text-muted-foreground">
          {failure.kind === "auth"
            ? "The CRM credential needs attention."
            : failure.kind === "unmapped"
              ? "Earshot could not map an approved value to the CRM."
              : failure.kind === "validation"
                ? "The CRM refused an approved value."
                : `The CRM reported a ${failure.kind.replaceAll("_", " ")} error.`}
          {failure.field ? ` Field: ${failure.field}.` : ""}
        </p>
      )}
      {records.length > 0 && <RecordLinks records={records} />}
      {jobId && (
        <div className="flex flex-wrap gap-2">
          {canRetry(p) && (
            <Button
              variant="outline"
              size="sm"
              aria-disabled={requested === s?.attempt}
              onClick={(event) => retry(event.currentTarget)}
            >
              Retry
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={show}
            onClick={async () => {
              setShow(!show);
              if (show) return;
              setPreview(null);
              setMessage("Preparing the write preview…");
              const value = await fetchPreview(item.sessionId, { jobId });
              setPreview(value);
              setMessage(value ? "" : "The approved plan is no longer available.");
            }}
          >
            {show ? "Close preview" : "Preview the write"}
          </Button>
        </div>
      )}
      {show && preview && <Requests preview={preview} />}
      {message && (requested === null || s?.attempt === requested) && (
        <p role="status" className="text-muted-foreground text-xs">
          {message}
        </p>
      )}
    </div>
  );
}
