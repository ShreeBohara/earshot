"use client";

import { Badge } from "@earshot/ui/components/badge";
import { Button } from "@earshot/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { type ConnectionSummary, disconnect, type Refusal } from "./connection-api";

export function ConnectionRow({
  connection,
  canChange,
  onDisconnected,
  onRefusal,
}: {
  connection: ConnectionSummary;
  canChange: boolean;
  onDisconnected: () => void;
  onRefusal: (failure: Refusal) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const keep = useRef<HTMLButtonElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const active = connection.status === "active";
  const name = connection.accountName || connection.accountId;

  useEffect(() => {
    if (confirming) keep.current?.focus();
  }, [confirming]);

  function cancel() {
    setConfirming(false);
    setError("");
    requestAnimationFrame(() => trigger.current?.focus());
  }

  async function revoke() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const result = await disconnect(connection.id);
      if (result.ok) onDisconnected();
      else {
        setError(result.message);
        onRefusal(result);
      }
    } catch {
      setError("Earshot couldn’t confirm the disconnect. Reload to check the connection.");
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="grid gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 id={`crm-account-${connection.id}`} className="wrap-anywhere font-medium">
            {name}
          </h3>
          <p className="mt-1 wrap-anywhere font-mono text-muted-foreground text-xs">
            {connection.apiBase}
          </p>
        </div>
        <Badge variant={active ? "synced" : "conflict"}>
          {active ? "Connected" : "Needs a new key"}
        </Badge>
      </div>
      {!active && (
        <p className="text-pretty text-sm">
          Twenty no longer accepts this key. Disconnect this workspace, then connect it again with a
          valid key.
        </p>
      )}
      {canChange && (
        <>
          <div hidden={confirming}>
            <Button
              ref={trigger}
              aria-describedby={`crm-account-${connection.id}`}
              variant="outline"
              onClick={() => setConfirming(true)}
            >
              Disconnect
            </Button>
          </div>
          {confirming && (
            <fieldset aria-label="Confirm disconnect" className="grid gap-3 border-t pt-4 text-sm">
              <p className="text-pretty">
                Disconnect <strong className="wrap-anywhere">{name}</strong>? Earshot will remove
                the stored key and stop sending changes to this workspace.
              </p>
              {error && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  ref={keep}
                  variant="outline"
                  aria-disabled={pending}
                  onClick={() => {
                    if (!pending) cancel();
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !pending) cancel();
                  }}
                >
                  Keep connection
                </Button>
                <Button
                  variant="destructive"
                  aria-disabled={pending}
                  onClick={revoke}
                  onKeyDown={(event) => {
                    if (event.key === "Escape" && !pending) cancel();
                  }}
                >
                  {pending ? "Disconnecting…" : "Confirm disconnect"}
                </Button>
              </div>
              <span className="sr-only" role="status">
                {pending ? "Disconnecting the workspace." : ""}
              </span>
            </fieldset>
          )}
        </>
      )}
    </li>
  );
}
