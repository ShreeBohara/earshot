// @earshot/crm/testing (Phase 6 WP2; docs/adr/0041): the reference CRM, the conformance suite's
// harness types, seeded faults, and what tests build plans from; and for the outbox (WP3), the
// Workflows engine simulator and the outbox's world in memory. Worker-safe (no Node APIs and no
// Vitest), so the outbox's tests can run MemoryCrm in workerd too; no Worker's own code imports it.
export { type DemoRaw, demoHarness, demoMirrorValues, memoryDemoRaw } from "./demo-harness";
export { type DemoChangeRow, MemoryDemoStore } from "./demo-store";
export {
  type EngineFaults,
  type EngineOptions,
  type EngineStatus,
  parkedIO,
  WorkflowEngine,
} from "./engine";
export {
  FAKE_TWENTY_API,
  FAKE_TWENTY_MEMBER,
  FAKE_TWENTY_STAGES,
  FakeTwenty,
  type FakeTwentyOptions,
  fakeTwenty,
} from "./fake-twenty";
export { type FaultPlan, type FaultPoint, faultSchedule, seeded } from "./faults";
export type {
  ConformanceHarness,
  Fixture,
  FixtureEdit,
  HarnessAnswer,
  Made,
  MirrorValues,
  RawRecord,
} from "./harness";
export {
  MEMORY_CRM_API,
  MEMORY_MARKER_PROPERTY,
  MEMORY_OWNER,
  MEMORY_STAGES,
  MemoryCrm,
  type MemoryCrmOptions,
  type MemoryInjection,
  memoryCapabilities,
  memoryColumn,
  memoryCrmAdapter,
  memorySpecs,
} from "./memory-crm";
export {
  counterUuid,
  type MemoryAuditEntry,
  type MemoryCheckpoint,
  type MemoryMirrorChange,
  type MemorySyncOptions,
  MemorySyncWorld,
} from "./memory-sync";
export {
  approvalPayload,
  debriefDrafts,
  type FixtureDebrief,
  type FixtureProposal,
  type FixtureTarget,
  type LinkedTarget,
  type MemoryAccounts,
  memoryAccounts,
  memoryConnection,
  SCENARIO_KINDS,
  type ScenarioKind,
  scenarioProposal,
  seedDebrief,
  seenFields,
  UNDO_WINDOW_MS,
  undoPayload,
} from "./outbox-fixtures";
export {
  mirrorRef,
  PROPOSED_AT,
  planInput,
  proposalView,
  reviewView,
  type TargetSpec,
  testUuid,
} from "./proposals";
export {
  type LiveTwentyOptions,
  liveTwentyContext,
  liveTwentyHarness,
  readTwentyRecord,
  twentyHarness,
} from "./twenty-harness";
export { MemoryWatch } from "./watch";
