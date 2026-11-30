"use client";

import { Button } from "@earshot/ui/components/button";
import { inputClassName } from "@earshot/ui/components/input";
import { Label } from "@earshot/ui/components/label";
import { cn } from "@earshot/ui/lib/utils";
import { type FormEvent, useRef, useState } from "react";
import { type ConnectionSummary, connect, type Refusal } from "./connection-api";

export function ConnectForm({
  onConnected,
  onRefusal,
}: {
  onConnected: (connection: ConnectionSummary) => void;
  onRefusal: (failure: Refusal) => void;
}) {
  const url = useRef<HTMLInputElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<Refusal | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !url.current || !key.current) return;
    const apiBase = url.current.value.trim();
    const apiKey = key.current.value.trim();
    // The key has no field name, state, draft or persistence. Clear the input *before* the request.
    key.current.value = "";
    if (!apiKey) {
      setFailure({ ok: false, code: "invalid_credential", message: "Enter a Twenty API key." });
      key.current.focus();
      return;
    }
    setFailure(null);
    setPending(true);
    try {
      const result = await connect(apiBase, apiKey);
      if (result.ok) {
        onConnected(result.connection);
      } else {
        setFailure(result);
        if (result.code === "origin_not_allowed" || result.code === "invalid_request") {
          url.current?.focus();
        } else {
          key.current?.focus();
        }
        onRefusal(result);
      }
    } catch {
      setFailure({
        ok: false,
        code: "unknown",
        message: "Earshot couldn’t confirm the connection. Reload to check its status.",
      });
      key.current?.focus();
    } finally {
      setPending(false);
    }
  }

  const invalidUrl = failure?.code === "origin_not_allowed" || failure?.code === "invalid_request";
  const invalidKey = failure?.code === "invalid_credential";
  return (
    <form onSubmit={submit} className="grid gap-5" aria-label="Connect Twenty" autoComplete="off">
      <div className="grid gap-2">
        <Label htmlFor="twenty-url">Workspace URL</Label>
        <input
          ref={url}
          id="twenty-url"
          type="url"
          required
          readOnly={pending}
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://crm.example.com"
          aria-invalid={invalidUrl || undefined}
          aria-describedby={invalidUrl ? "twenty-error" : undefined}
          className={cn(inputClassName, "h-10")}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="twenty-key">API key</Label>
        <input
          ref={key}
          id="twenty-key"
          type="password"
          required
          readOnly={pending}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          autoCorrect="off"
          aria-invalid={invalidKey || undefined}
          aria-describedby={invalidKey ? "twenty-error twenty-key-hint" : "twenty-key-hint"}
          className={cn(inputClassName, "h-10 font-mono")}
        />
        <p id="twenty-key-hint" className="text-muted-foreground text-sm">
          Use an API key from this Twenty workspace. Earshot encrypts it on the server.
        </p>
      </div>
      {failure && (
        <p id="twenty-error" role="alert" className="text-destructive text-sm">
          {failure.message}
        </p>
      )}
      <div>
        <Button type="submit" size="lg" aria-disabled={pending}>
          {pending ? "Verifying…" : "Verify and connect"}
        </Button>
        <span role="status" className="sr-only">
          {pending ? "Verifying your Twenty workspace." : ""}
        </span>
      </div>
    </form>
  );
}
