import type { Metadata } from "next";
import { CrmConnections } from "@/components/crm-connections/crm-connections";
import { requireViewer } from "@/lib/auth/viewer";

export const metadata: Metadata = { title: "CRM · Settings · Earshot" };

export default async function CrmSettingsPage() {
  await requireViewer("/settings/crm");
  return (
    <div className="grid max-w-2xl gap-8">
      <header className="grid gap-2">
        <h1 className="font-serif text-4xl tracking-tight">CRM</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">
          Choose where Earshot sends this workspace’s approved changes.
        </p>
      </header>
      <CrmConnections />
    </div>
  );
}
