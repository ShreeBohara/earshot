"use client";

import { Button } from "@earshot/ui/components/button";
import { toast } from "@earshot/ui/components/toast";
import { useTransition } from "react";
import { loadSampleAccountHistoriesAction } from "@/app/actions/samples";

/**
 * "Load sample account histories" (Phase 7 WP3): accounts.v1's 21 debriefs on four demo
 * companies, with the demo CRM if it isn't loaded. It stays focusable while it works
 * (`aria-disabled`, not `disabled`), so focus never drops to the page.
 */
export function SampleHistoriesButton({
  variant = "outline",
}: {
  variant?: "default" | "outline";
}) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant={variant}
      size="sm"
      aria-disabled={pending || undefined}
      className="aria-disabled:opacity-50"
      onClick={() => {
        if (pending) return;
        startTransition(async () => {
          const result = await loadSampleAccountHistoriesAction();
          toast.add({
            title: result.message,
            type: result.status === "error" ? "error" : "success",
          });
        });
      }}
    >
      {pending ? "Loading…" : "Load sample account histories"}
    </Button>
  );
}
