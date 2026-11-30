"use client";
import type { ReviewInput } from "@earshot/core";
import { Button } from "@earshot/ui/components/button";
import { useRef, useState } from "react";

import { CRM_PROVIDER_NAMES } from "@/lib/crm-provider-names";
import type { WritePreview } from "@/lib/sync/review-plan";

export async function fetchPreview(
  sessionId: string,
  body: { jobId: string } | { reviews: ReviewInput[] },
): Promise<WritePreview | null> {
  try {
    const answer = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/sync/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!answer.ok) return null;
    const preview = (await answer.json()) as WritePreview;
    return Object.hasOwn(CRM_PROVIDER_NAMES, preview.provider) &&
      typeof preview.accountId === "string" &&
      preview.accountId.length > 0
      ? preview
      : null;
  } catch {
    return null;
  }
}

export function Requests({ preview }: { preview: WritePreview }) {
  return (
    <div className="grid min-w-0 gap-2 text-sm">
      <p className="wrap-anywhere">
        {CRM_PROVIDER_NAMES[preview.provider]}
        {preview.provider !== "demo" && ` · Account ID ${preview.accountId}`} ·{" "}
        {preview.requests.length} {preview.requests.length === 1 ? "request" : "requests"}
      </p>
      <ol className="grid min-w-0 gap-2">
        {preview.requests.map((r, index) => (
          <li
            key={`${index}-${r.method}-${r.url}`}
            className="min-w-0 rounded-lg border bg-muted/40 p-3"
          >
            <p className="wrap-anywhere font-mono text-xs">
              <strong>{r.method}</strong> {r.url}
            </p>
            <pre className="mt-2 whitespace-pre-wrap wrap-anywhere text-xs">
              {JSON.stringify({ headers: r.headers, body: r.body }, null, 2)}
            </pre>
          </li>
        ))}
      </ol>
    </div>
  );
}

type Draft = {
  proposalId: string;
  signature: string | null;
  reviewId: string | null;
  preview: WritePreview | null;
  status: "choose" | "pending" | "failed" | "ready";
};
export interface PreviewBinding {
  draft: Draft | null;
  toggle: () => void;
}
export function PreviewControl({ draft, toggle }: PreviewBinding) {
  return (
    <div className="grid min-w-0 justify-items-start gap-2">
      <Button variant="ghost" size="sm" onClick={toggle} aria-expanded={!!draft}>
        {draft ? "Close preview" : "Preview the write"}
      </Button>
      {draft && (
        <div className="grid w-full gap-3 rounded-lg border p-3">
          <p role="status" className="text-sm">
            {draft.status === "pending"
              ? "Preparing the write preview…"
              : draft.status === "choose"
                ? "Choose the record or finish your edit to preview it."
                : draft.status === "failed"
                  ? "This write has no available CRM plan. Check the record and connection, then try again."
                  : "Review these requests, then confirm the same decision to approve."}
          </p>
          {draft.preview && <Requests preview={draft.preview} />}
        </div>
      )}
    </div>
  );
}

/** Reserve the review id when the decision is first previewed. A different choice starts again.
 * A late response for a closed or changed draft cannot arm the current decision. */
export function useWritePreview() {
  const [draft, setDraft] = useState<Draft | null>(null);
  const current = useRef<Draft | null>(null);
  function set(value: Draft | null) {
    current.current = value;
    setDraft(value);
  }
  function open(proposalId: string) {
    set({ proposalId, signature: null, reviewId: null, preview: null, status: "choose" });
  }
  function decide(sessionId: string, review: ReviewInput) {
    const active = current.current;
    if (!active || active.proposalId !== review.proposalId || review.decision === "rejected")
      return null;
    const signature = JSON.stringify([
      review.decision,
      review.target,
      review.editDiff,
      review.seen,
    ]);
    if (
      active.signature === signature &&
      active.status === "ready" &&
      active.preview &&
      active.reviewId
    ) {
      return { reviewId: active.reviewId, hash: active.preview.hash };
    }
    if (active.signature !== signature || active.status !== "pending") {
      const next: Draft = {
        proposalId: review.proposalId,
        signature,
        reviewId: review.reviewId,
        preview: null,
        status: "pending",
      };
      set(next);
      void fetchPreview(sessionId, { reviews: [review] }).then((preview) => {
        if (current.current === next)
          set({ ...next, preview, status: preview ? "ready" : "failed" });
      });
    }
    return "wait" as const;
  }
  return { draft, open, close: () => set(null), decide };
}
