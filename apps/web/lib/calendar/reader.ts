import "server-only";
import { workspaceMemberAddresses } from "@earshot/db";
import type { Viewer } from "../auth/viewer";
import { getDb } from "../db";
import type { MeetingReader } from "./meetings";

/**
 * The viewer as the meeting reads need them: who they are, and their workspace members' addresses,
 * whose domains are the workspace's own (colleagues, never customers). The members are read on the
 * owner connection, since the tenant role can't read users.
 */
export async function meetingReader(viewer: Viewer): Promise<MeetingReader> {
  return {
    userId: viewer.user.id,
    workspaceId: viewer.workspaceId,
    memberAddresses: await workspaceMemberAddresses(await getDb(), viewer.workspaceId),
  };
}
