import { withViewer } from "@/lib/auth/viewer";
import { keyRouteDeps } from "@/lib/keys/deps";
import { deviceKeysOnly } from "@/lib/keys/http";
import { deleteVaultRoute, listVaultRoute } from "@/lib/keys/routes";

export const dynamic = "force-dynamic";

/** List encrypted legacy rows as metadata. */
export const GET = withViewer(async (viewer, request) =>
  listVaultRoute(viewer, request, await keyRouteDeps()),
);

/** Earlier clients receive a fixed retirement response before their input is read. */
export const PUT = deviceKeysOnly;

/** Removes a stored key, named by `{ provider, label? }`. Works while the vault is off. */
export const DELETE = withViewer(async (viewer, request) =>
  deleteVaultRoute(viewer, request, await keyRouteDeps()),
);
