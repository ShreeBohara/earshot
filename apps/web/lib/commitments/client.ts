// Sending a change to one of the rep's commitments (Phase 7 WP4): `PATCH /api/commitments/:id`
// from the ledger and the account page. The page applies the change at once and puts back what the
// server says when it answers (components/commitments/use-ledger.ts).
import type {
  CommitmentRouteErrorBody,
  CommitmentRouteRequest,
  CommitmentRouteResponse,
} from "@earshot/core";

/** A change the rep makes: a status or an owner. */
export type CommitmentChange = CommitmentRouteRequest;

/** How the page sends a change; stories and tests pass their own. */
export type SendCommitmentChange = (
  id: string,
  change: CommitmentChange,
) => Promise<CommitmentRouteResponse>;

/** The route refused a change, or couldn't be reached. */
export class CommitmentChangeError extends Error {
  readonly status: number;
  readonly code: CommitmentRouteErrorBody["error"] | "network";

  constructor(status: number, code: CommitmentRouteErrorBody["error"] | "network") {
    super(`commitment change failed: ${code}`);
    this.name = "CommitmentChangeError";
    this.status = status;
    this.code = code;
  }
}

/** Sends a change to the route. */
export const sendCommitmentChange: SendCommitmentChange = async (id, change) => {
  let response: Response;
  try {
    response = await fetch(`/api/commitments/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(change),
      credentials: "same-origin",
    });
  } catch {
    throw new CommitmentChangeError(0, "network");
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as CommitmentRouteErrorBody | null;
    throw new CommitmentChangeError(response.status, body?.error ?? "server_error");
  }
  return (await response.json()) as CommitmentRouteResponse;
};
