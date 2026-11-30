import { MAX_SYNC_ATTEMPTS } from "@earshot/core";
import type { InboxProposal } from "./types";
export function safeToReopen(p: InboxProposal) {
  const s = p.sync;
  if (s?.state === "syncing" || s?.state === "synced") return false;
  return !(s?.state === "failed" && (s.error.landed.length || s.error.code === "delivery_unknown"));
}
export function canRetry(p: InboxProposal) {
  const s = p.sync;
  return (
    s?.state === "failed" &&
    s.reviewId === p.review?.reviewId &&
    s.error.retryable &&
    s.attempt < MAX_SYNC_ATTEMPTS
  );
}
export function needsSyncRead(p: InboxProposal) {
  if (!p.review?.syncEligibleAt) return false;
  if (p.delivery?.reviewId !== p.review.reviewId) return true;
  return p.delivery.job?.state === "pending" || p.delivery.job?.state === "syncing";
}
