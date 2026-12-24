// Development-only entry. Its synthetic scenario and cassette routes contain committed fixtures.
import { handleE2eRequest } from "./e2e-scenario";
import EdgeWorker from "./index";

export { demoCassette, turnCassette } from "./e2e-cassette";
export { ConnectionDO, SessionDO, SyncWorkflow, WatchDO } from "./index";
/** The production entrypoint, plus the scenario route. */
export default class E2eEdgeWorker extends EdgeWorker {
  override fetch(request: Request): Promise<Response> | Response {
    return handleE2eRequest(request) ?? super.fetch(request);
  }
}
