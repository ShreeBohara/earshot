// The memory reader eval (Phase 7 WP1; ADR 0057): v1's 200 questions through `@earshot/agent/memory`
// on both adapters' offline cassettes, built from the fixture's references with seeded, labelled
// faults (`./cassettes.ts`, `./oracle.ts`); the replay, metrics, report and CI's gate
// (`./eval.ts`, `eval:memory-model --check`); and the live runner's logic (`./live.ts`,
// `memory:live`, which only a person runs).
export {
  faultCassetteName,
  generateMemoryCassettes,
  MEMORY_FAULT_KINDS,
  MEMORY_FAULT_RATE,
  MEMORY_LABELS_VERSION,
  MEMORY_SEED,
  MemoryFault,
  type MemoryFaultKind,
  MemoryLabels,
  seedMemoryFaults,
  serializeMemoryLabels,
} from "./cassettes";
export {
  type CandidateRow,
  type Count,
  candidateRow,
  type MemoryModelMetrics,
  type MemoryRun,
  memoryModelGateFailures,
  memoryModelMarkdown,
  memoryModelMetrics,
  replayMemoryModel,
  replayMemoryQuestion,
} from "./eval";
export {
  estimateMemoryLive,
  estimateMemoryQuestion,
  MEMORY_LIVE_DEFAULT_BUDGET_USD,
  MEMORY_LIVE_DEFAULT_PACE_MS,
  MEMORY_LIVE_FEEDBACK_TOKENS,
  MEMORY_LIVE_FLAG,
  MEMORY_LIVE_KEYS,
  MEMORY_LIVE_MAX_BUDGET_USD,
  MEMORY_LIVE_MAX_WAIT_MS,
  MEMORY_LIVE_RATE_RETRIES,
  MEMORY_LIVE_WORST_ATTEMPTS,
  type MemoryLiveAnswer,
  type MemoryLiveEstimate,
  type MemoryLivePlan,
  type MemoryLivePlanInput,
  type MemoryLiveProviderReport,
  type MemoryLiveReport,
  memoryEstimateMarkdown,
  memoryLiveMarkdown,
  planMemoryLive,
  type QuestionEstimate,
  type RunMemoryLiveOptions,
  runMemoryLive,
} from "./live";
export {
  type OracleQuestion,
  oracleAnswer,
  type PromptTurn,
  sentenceSpans,
  supportingSpan,
  type ToolAnswer,
} from "./oracle";
export {
  type FixtureQuestion,
  fixtureSources,
  type MemoryFixture,
  preparedQuestion,
  type QuestionInput,
  questionInput,
} from "./questions";
