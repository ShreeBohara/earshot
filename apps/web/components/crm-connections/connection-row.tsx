"use client";

import { Badge } from "@earshot/ui/components/badge";
import { Button } from "@earshot/ui/components/button";
import { useEffect, useRef, useState } from "react";
import { type ConnectionSummary, disconnect, type Refusal, switchToUser } from "./connection-api";

import { ProviderForm } from "./provider-form";
export function ConnectionRow({
  connection,
  canChange,
  oauth,
  onUpdated,
  onDisconnected,
  onRefusal,
}: {
  connection: ConnectionSummary;
  canChange: boolean;
  oauth: boolean;
  onUpdated: (message?: string) => void;
  onDisconnected: (providerRevoked?: boolean) => void;
  onRefusal: (failure: Refusal) => void;
}) {
  const [change, setChange] = useState<"key" | "oauth" | null>(null);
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
      if (result.ok) onDisconnected(result.providerRevoked);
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
          The CRM no longer accepts this credential. Replace it with a verified credential for this
          account.
        </p>
      )}
      {connection.authType === "oauth_user" && (
        <p className="text-sm">Personal HubSpot access. Shared polling is paused.</p>
      )}
      {error && !confirming && <p role="alert">{error}</p>}
      {canChange && connection.revision && (
        <div className="grid justify-items-start gap-3">
          <Button
            variant="outline"
            aria-expanded={change === "key"}
            aria-controls={change === "key" ? `replace-${connection.id}` : undefined}
            onClick={() => setChange(change === "key" ? null : "key")}
          >
            {connection.authType === "oauth_user"
              ? "Restore shared delivery"
              : "Replace credential"}
          </Button>
          {oauth &&
            connection.canAuthorizePersonal !== false &&
            connection.provider === "hubspot" && (
              <Button
                variant="outline"
                aria-expanded={change === "oauth"}
                aria-controls={change === "oauth" ? `authorize-${connection.id}` : undefined}
                onClick={() => setChange(change === "oauth" ? null : "oauth")}
              >
                {connection.authType === "oauth_user"
                  ? "Reauthorize personal access"
                  : "Switch to personal HubSpot access"}
              </Button>
            )}
          {change === "key" && (
            <div id={`replace-${connection.id}`}>
              <ProviderForm
                existing={connection}
                onRefusal={onRefusal}
                onConnected={(_, revoked) => {
                  setChange(null);
                  onUpdated(
                    revoked === false
                      ? "Shared delivery restored. Remove the previous Earshot authorization in HubSpot; its revocation could not be confirmed."
                      : "Credential verified and replaced.",
                  );
                }}
              />
            </div>
          )}
          {change === "oauth" && (
            <div id={`authorize-${connection.id}`} className="grid gap-3 text-sm">
              <p>
                After this switch, only the Earshot owner who authorizes HubSpot can send approved
                creates and activities on this connection. Shared polling stops. Existing shared
                records stay available. Field replacements require workspace access. Restore shared
                delivery here with a verified Service Key for this same HubSpot account.
              </p>
              <Button
                disabled={pending}
                onClick={async () => {
                  setPending(true);
                  setError("");
                  try {
                    const r = await switchToUser(connection);
                    if (r.ok) window.location.assign(r.location);
                    else {
                      setError(r.message);
                      onRefusal(r);
                    }
                  } catch {
                    setError("Personal authorization could not be started.");
                  } finally {
                    setPending(false);
                  }
                }}
              >
                Continue to HubSpot
              </Button>
            </div>
          )}
        </div>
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
