import { withViewer } from "@/lib/auth/viewer";
import { crmConnectionDeps } from "@/lib/crm-connections/deps";
import { finishGrant } from "@/lib/crm-connections/oauth";
export const dynamic = "force-dynamic";
export const GET = withViewer((viewer, request) =>
  finishGrant(viewer, request, crmConnectionDeps()),
);
