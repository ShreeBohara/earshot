import { withViewer } from "@/lib/auth/viewer";
import { crmConnectionDeps } from "@/lib/crm-connections/deps";
import { beginGrant } from "@/lib/crm-connections/oauth";
export const dynamic = "force-dynamic";
export const POST = withViewer((viewer, request) =>
  beginGrant(viewer, request, crmConnectionDeps()),
);
