// The commitment ledger's route (Phase 7 WP4, docs/adr/0059): `PATCH /api/commitments/:id`, how
// the ledger changes one of the rep's commitments: its status, or who owns it. (The account page
// only lists them, and links to the ledger.)
//
// Like the review and policy routes', these schemas aren't exported to JSON Schema or Pydantic:
// only TypeScript speaks the route.
import { z } from "zod";

/** The largest request body the route reads: 1 KiB. A change is one short field. */
export const MAX_COMMITMENT_REQUEST_BYTES = 1024;

/** Where a promise stands, as the rep says: open until they mark it kept, missed, or cancelled. */
export const CommitmentStatus = z.enum(["open", "kept", "missed", "cancelled"]);
export type CommitmentStatus = z.infer<typeof CommitmentStatus>;

/** Who made the promise: the rep, or the people they met (the prospect). */
export const CommitmentOwner = z.enum(["rep", "prospect"]);
export type CommitmentOwner = z.infer<typeof CommitmentOwner>;

/** What the route takes: exactly one change, a status or an owner. */
export const CommitmentRouteRequest = z.union([
  z.strictObject({ status: CommitmentStatus }),
  z.strictObject({ owner: CommitmentOwner }),
]);
export type CommitmentRouteRequest = z.infer<typeof CommitmentRouteRequest>;

/** The kept rate's window: commitments due in the last 90 days, today included (docs/adr/0059). */
export const KEPT_RATE_DAYS = 90;
/** The fewest kept and missed commitments a kept rate is shown for: fewer say nothing yet. */
export const KEPT_RATE_MIN = 3;

/** A commitment as the change left it. */
export interface CommitmentStateView {
  readonly id: string;
  readonly status: CommitmentStatus;
  readonly owner: CommitmentOwner;
  /** `said` or `assumed` while the owner is read from the rep's words; `set` once the rep sets it. */
  readonly ownerSource: "said" | "assumed" | "set";
  /** ISO 8601, or null until the rep changes the status. */
  readonly statusChangedAt: string | null;
}

/** `PATCH /api/commitments/:id`, 200. */
export interface CommitmentRouteResponse {
  readonly commitment: CommitmentStateView;
  /** False when the commitment already said so: nothing written, nothing audited. */
  readonly changed: boolean;
}

/**
 * Why the route refused a request: a fixed code, and nothing quoted from the request.
 *
 * - `not_found` (404): no such commitment, or it isn't from one of the viewer's own debriefs.
 */
export type CommitmentRouteError =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "invalid_request"
  | "too_large"
  | "server_error";

/** The body of every refusal. */
export interface CommitmentRouteErrorBody {
  readonly error: CommitmentRouteError;
  readonly message: string;
}
