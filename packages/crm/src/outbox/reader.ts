import type { SyncJob, SyncStore } from "./io";

/** The job fields needed before the loader knows the session's user. */
type SyncJobHeader = Pick<
  SyncJob,
  "proposalId" | "provider" | "connectionId" | "state" | "attempt" | "errorKind" | "notBefore"
>;

export interface SyncReader {
  job(jobId: string): Promise<SyncJobHeader | null>;
  sessionOf: SyncStore["sessionOf"];
}

/** Expose only the two lookups and the fields needed by the loader and Retry. */
export function syncReader(store: Pick<SyncStore, "job" | "sessionOf">): SyncReader {
  return {
    async job(id) {
      const job = await store.job(id);
      if (!job) return null;
      const { proposalId, provider, connectionId, state, attempt, errorKind, notBefore } = job;
      return { proposalId, provider, connectionId, state, attempt, errorKind, notBefore };
    },
    sessionOf: (id) => store.sessionOf(id),
  };
}
