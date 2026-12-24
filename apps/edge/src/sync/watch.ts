// How the edge Worker hears that a workspace is in use (docs/adr/0075): the web app's signed-in
// requests say so (the `watchWorkspace` RPC), and so does the flush consumer when a seal made jobs.
// `WatchDO` (./watch-do.ts) then follows its jobs and its CRM.

const WORKSPACE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Puts a workspace on the watch. Only bound Workers can call the RPC. */
export async function watchWorkspace(env: Env, workspaceId: unknown): Promise<void> {
  if (typeof workspaceId !== "string" || !WORKSPACE_ID.test(workspaceId)) {
    throw new TypeError("Not a workspace's id");
  }
  await env.WATCH.get(env.WATCH.idFromName("watch")).active(workspaceId);
}
