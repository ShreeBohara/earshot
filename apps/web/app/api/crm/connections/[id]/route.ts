import { withViewer } from "@/lib/auth/viewer";
import { crmConnectionDeps } from "@/lib/crm-connections/deps";
import { crmConnectionsRoute } from "@/lib/crm-connections/routes";
export const dynamic = "force-dynamic";
export const DELETE = withViewer<{ params: Promise<{ id: string }> }>(
  async (viewer, request, { params }) =>
    crmConnectionsRoute(viewer, request, crmConnectionDeps(), (await params).id),
);

export const PUT = DELETE;
