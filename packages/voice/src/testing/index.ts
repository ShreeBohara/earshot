// `@earshot/voice/testing`: fakes for tests, `pnpm dev` without keys, and the end-to-end eval.
// Never import it from production code; the web app's bundle check fails if FAKE_STT_MARKER
// turns up in a production bundle.
export { FakeCaptureSource } from "./fake-capture";
export { FakePageLifecycle } from "./fake-page";
export {
  type FakeProposal,
  FakeSessionConnection,
  FakeSessionServer,
  type FakeSessionServerOptions,
  type FakeSessionTicket,
  type FakeTurn,
  NO_TARGET,
} from "./fake-session-server";
export { FakeServerSocket, FakeSocketServer, settle } from "./fake-socket";
export {
  createFakeSttAdapter,
  FAKE_STT_MARKER,
  type FakeSttAdapter,
  type FakeSttFaults,
  type FakeSttOptions,
  type FakeSttPause,
  type FakeSttScript,
  type FakeSttStats,
  type FakeSttTurn,
  type FakeSttWord,
  fakeCredential,
  scriptWords,
  spreadWords,
} from "./fake-stt";
export {
  createFakeWitness,
  type FakeWitness,
  type FakeWitnessOptions,
  type FakeWitnessTurn,
} from "./fake-witness";
