// The capture page's accounts, in the viewer's tenant transaction: the recent ones its picker opens
// with, and the one `?account=` names. A debrief must be able to start without them, so a failed
// read is logged and leaves the picker out.
import "server-only";
import { schema } from "@earshot/db";
import { and, eq } from "drizzle-orm";
import { listAccounts } from "../accounts/load";
import { type TenantTx, withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import type { Logger } from "../log";
import { type CaptureAccounts, NO_ACCOUNTS, RECENT_ACCOUNTS } from "./accounts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function loadCaptureAccounts(
  tx: TenantTx,
  viewer: { readonly userId: string; readonly workspaceId: string },
  accountId: string | undefined,
): Promise<CaptureAccounts> {
  const { crmEntities } = schema;
  const { accounts } = await listAccounts(tx, viewer);
  const [chosen] =
    accountId && UUID.test(accountId)
      ? await tx
          .select({ id: crmEntities.id, name: crmEntities.name })
          .from(crmEntities)
          .where(
            and(
              eq(crmEntities.workspaceId, viewer.workspaceId),
              eq(crmEntities.kind, "company"),
              eq(crmEntities.id, accountId.toLowerCase()),
            ),
          )
          .limit(1)
      : [];
  return {
    recent: accounts
      .slice(0, RECENT_ACCOUNTS)
      .map(({ id, name, domain }) => ({ id, name, domain })),
    chosen: chosen ?? null,
  };
}

export async function readCaptureAccounts(
  viewer: Viewer,
  accountId: string | undefined,
  log: Logger,
): Promise<CaptureAccounts> {
  try {
    return await withViewerTenant(
      (tx) =>
        loadCaptureAccounts(
          tx,
          { userId: viewer.user.id, workspaceId: viewer.workspaceId },
          accountId,
        ),
      viewer,
    );
  } catch (error) {
    log.error("capture accounts load failed", { error });
    return NO_ACCOUNTS;
  }
}
