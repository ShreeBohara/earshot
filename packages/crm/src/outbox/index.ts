// @earshot/crm/outbox (Phase 6 WP3; docs/adr/0040): the sync outbox's orchestration, written once
// over a step runner (`StepRunner`, Workflows' semantics) and the outside world (`SyncIO`), so the
// edge Worker's `SyncWorkflow`, the engine simulator (`@earshot/crm/testing`), and the web app's
// development runner run the same code. Worker-safe: pure TypeScript, no Node APIs.
export {
  type DispatchRefusal,
  dispatchList,
  INSTANCE_EXISTS,
  instanceId,
  MAX_DISPATCH,
  parseSyncParams,
  type StartReport,
} from "./dispatch";
export type {
  MirrorLiveValue,
  MirrorRow,
  SyncAppend,
  SyncAppendOptions,
  SyncAppendOutcome,
  SyncConnection,
  SyncIO,
  SyncJob,
  SyncJobItem,
  SyncJobPatch,
  SyncJobState,
  SyncParams,
  SyncRunResult,
  SyncStore,
  SyncTenant,
  WorkspaceCrm,
} from "./io";
export { SYNC_JOB_STATES } from "./io";
export {
  chosenEntityId,
  DEMO_ROW_PREFIX,
  entityIdsOf,
  isDemoRow,
  isSyncableApproval,
  makeSyncJobs,
  retryableKind,
  syncDestination,
  syncJobItems,
} from "./jobs";
export { type LocalStepOptions, LocalSyncRunner, localSteps } from "./local";
export {
  checkSyncAppend,
  conflictedPayload,
  conflictReopen,
  eventLineSha256,
  failedPayload,
  type MovedField,
  type SyncAppendCheck,
  type SyncAuditEntry,
  startedPayload,
  syncAuditEntries,
  syncedPayload,
  syncedRecords,
} from "./log";
export { foldJob, type JobPlan, markersOf, mirrorRefOf, planJob } from "./plan";
export { type SyncReader, syncReader } from "./reader";
export {
  type CheckResult,
  type ClaimResult,
  checkJob,
  claimJob,
  conflictJob,
  type FoundConflict,
  failJob,
  type LoadedJob,
  loadJob,
  recordJob,
  runSyncJob,
  writeJob,
} from "./run";
export {
  backoffMs,
  CLAIM_STEP,
  CRM_STEP,
  DB_STEP,
  failure,
  faultOf,
  isNonRetryable,
  RETRY_LIMITS,
  retryDelayMs,
  type StepConfig,
  type StepContext,
  type StepFault,
  type StepRetries,
  type StepRunner,
  SyncStepError,
  stepFault,
  unencodedFailure,
} from "./steps";
export {
  type InstanceState,
  makeMissedJobs,
  SWEEP_LIMIT,
  type SweepCandidate,
  type SweepDeps,
  type SweepReport,
  type SyncInstances,
  sweepSync,
} from "./sweep";
export {
  afterCheck,
  markActive,
  runWatch,
  WATCH_EVERY_MS,
  WATCH_FOR_MS,
  type WatchCheck,
  type Watched,
  type WatchStore,
} from "./watch";
