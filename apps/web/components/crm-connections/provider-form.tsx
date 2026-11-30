"use client";
import { Button } from "@earshot/ui/components/button";
import { inputClassName } from "@earshot/ui/components/input";
import { Label } from "@earshot/ui/components/label";
import { useId, useRef, useState } from "react";
import { CRM_PROVIDER_NAMES } from "@/lib/crm-provider-names";
import { ConnectForm } from "./connect-form";
import {
  type ConnectionSettings,
  type ConnectionSummary,
  connect,
  type Refusal,
} from "./connection-api";
export function ProviderForm({
  available,
  existing,
  onConnected,
  onRefusal,
}: {
  available?: ConnectionSettings["providers"];
  existing?: ConnectionSummary;
  onConnected: (c: ConnectionSummary, providerRevoked?: boolean) => void;
  onRefusal: (r: Refusal) => void;
}) {
  const [provider, setProvider] = useState<ConnectionSummary["provider"]>(
    existing?.provider ?? (available?.twenty === false ? "hubspot" : "twenty"),
  );
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const key = useRef<HTMLInputElement>(null),
    field = useId();
  const name = CRM_PROVIDER_NAMES[provider];
  const label = { twenty: "API key", attio: "Workspace token", hubspot: "Service Key" }[provider];
  return (
    <div className="grid gap-4">
      {!existing && (
        <div className="grid gap-2">
          <Label htmlFor={field}>CRM</Label>
          <select
            id={field}
            className={inputClassName}
            disabled={pending}
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as typeof provider);
              setError("");
              if (key.current) key.current.value = "";
            }}
          >
            {available?.twenty !== false && (
              <option value="twenty">{CRM_PROVIDER_NAMES.twenty}</option>
            )}
            <option value="hubspot">{CRM_PROVIDER_NAMES.hubspot}</option>
            <option value="attio">{CRM_PROVIDER_NAMES.attio}</option>
          </select>
        </div>
      )}
      {provider === "twenty" && !existing ? (
        <ConnectForm onConnected={onConnected} onRefusal={onRefusal} />
      ) : (
        <form
          autoComplete="off"
          aria-label={`Connect ${name}`}
          className="grid gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (pending || !key.current) return;
            const secret = key.current.value.trim();
            key.current.value = "";
            setPending(true);
            setError("");
            try {
              const result = await connect(
                existing?.apiBase ??
                  (provider === "hubspot" ? "https://api.hubapi.com" : "https://api.attio.com"),
                secret,
                provider,
                existing,
              );
              if (result.ok) onConnected(result.connection, result.providerRevoked);
              else {
                setError(result.message);
                onRefusal(result);
              }
            } catch {
              setError("The connection could not be confirmed.");
            } finally {
              setPending(false);
            }
          }}
        >
          <Label htmlFor={`${field}-key`}>
            {name} {label}
          </Label>
          <input
            ref={key}
            id={`${field}-key`}
            type="password"
            className={inputClassName}
            readOnly={pending}
            required
            autoComplete="off"
            spellCheck={false}
          />
          <p className="text-sm text-muted-foreground">
            {provider === "hubspot"
              ? "Use a scoped Service Key for the account. Personal OAuth is available after workspace verification."
              : provider === "attio"
                ? "Use an Attio workspace token with object and member read access, plus record, note and task read/write access."
                : "Use a key for this same Twenty workspace."}
          </p>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={pending}>
            {pending ? "Verifying…" : existing ? "Verify and replace" : "Verify and connect"}
          </Button>
        </form>
      )}
    </div>
  );
}
