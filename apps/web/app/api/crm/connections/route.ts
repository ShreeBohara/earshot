import { withViewer } from "@/lib/auth/viewer";
import { crmConnectionDeps } from "@/lib/crm-connections/deps";
import { crmConnectionsRoute } from "@/lib/crm-connections/routes";
export const dynamic = "force-dynamic";
export const GET = withViewer((viewer, request) =>
  crmConnectionsRoute(viewer, request, crmConnectionDeps()),
);
export const POST = GET;
