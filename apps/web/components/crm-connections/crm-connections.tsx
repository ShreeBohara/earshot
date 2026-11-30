"use client";

import { Button } from "@earshot/ui/components/button";
import { CableIcon } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { reauthHref } from "@/components/account/reauth-note";
import { linkButton } from "@/components/link-button";
import { type ConnectionSettings, type Refusal, readConnections } from "./connection-api";
import { ConnectionRow } from "./connection-row";
import { ProviderForm } from "./provider-form";

export function CrmConnections() {
  const [data, setData] = useState<ConnectionSettings | null>(null);
  const [failed, setFailed] = useState(false);
  const [readNumber, setReadNumber] = useState(0);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    readConnections(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) {
          setData(result);
          setFailed(false);
        }
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [readNumber]);

  // The server checks the same deadline on every change. Remove any credential field as soon as
  // the session ages out, including when returning to a backgrounded tab.
  useEffect(() => {
    if (!data?.steppedUp) return;
    const deadline = Date.parse(data.stepUpEndsAt);
    function expire() {
      if (Date.now() < deadline) return;
      if (panel.current?.contains(document.activeElement)) heading.current?.focus();
      setData((current) => current && { ...current, steppedUp: false });
    }
    const timer = window.setTimeout(expire, Math.max(0, deadline - Date.now()));
    document.addEventListener("visibilitychange", expire);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [data?.stepUpEndsAt, data?.steppedUp]);

  function reload(message = "") {
    heading.current?.focus();
    setFailed(false);
    setAdding(false);
    setData(null);
    setNotice(message);
    setReadNumber((value) => value + 1);
  }

  function refused(result: Refusal) {
    if (result.code === "already_connected" || result.code === "not_found") {
      reload(result.message);
    } else if (result.code === "step_up_required" || result.code === "forbidden") {
      heading.current?.focus();
      setNotice("");
      setData(
        (current) =>
          current &&
          (result.code === "step_up_required"
            ? { ...current, steppedUp: false }
            : { ...current, canManage: false }),
      );
    }
  }

  useEffect(() => {
    const url = new URL(window.location.href),
      status = url.searchParams.get("hubspot");
    if (status !== "connected" && status !== "failed" && status !== "revoke_pending") return;
    setNotice(
      status === "revoke_pending"
        ? "Personal access is connected. HubSpot could not confirm revocation of the previous grant."
        : status === "connected"
          ? "Personal HubSpot access is connected. Shared polling is paused."
          : "Personal HubSpot access could not be confirmed. Restart the switch from this account.",
    );
    url.searchParams.delete("hubspot");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
  }, []);
  const connected = Boolean(data?.connections.length);
  const canChange = Boolean(data?.canManage && data.steppedUp);
  const needsSignIn = data?.canManage && !data.steppedUp && (connected || data.ready);

  return (
    <section
      ref={panel}
      aria-labelledby="crm-connections-heading"
      className="grid gap-5 rounded-xl border bg-card px-5 py-5 text-card-foreground sm:px-6 sm:py-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b pb-4">
        <div className="flex items-center gap-3">
          <span className="grid size-9 place-items-center rounded-lg border bg-muted">
            <CableIcon className="size-5" aria-hidden="true" />
          </span>
          <h2
            ref={heading}
            tabIndex={-1}
            id="crm-connections-heading"
            className="rounded-sm font-medium text-xl tracking-tight outline-none focus-visible:focus-ring"
          >
            CRM connections
          </h2>
        </div>
        {data && !connected && <span className="text-muted-foreground text-sm">Not connected</span>}
      </div>
      <p
        role="status"
        className={
          notice || (!data && !failed) ? "text-pretty text-muted-foreground text-sm" : "sr-only"
        }
      >
        {!data && !failed ? "Loading connections…" : notice}
      </p>
      {failed && (
        <div className="grid justify-items-start gap-3">
          <p role="alert" className="text-sm">
            Earshot couldn’t load this workspace’s connections.
          </p>
          <Button variant="outline" onClick={() => reload()}>
            Try again
          </Button>
        </div>
      )}
      {data && (
        <>
          {connected && (
            <ul className="grid gap-5 divide-y [&>li:not(:last-child)]:pb-5">
              {data.connections.map((connection) => (
                <ConnectionRow
                  key={connection.id}
                  connection={connection}
                  oauth={Boolean(data.providers?.oauth)}
                  onUpdated={reload}
                  canChange={canChange}
                  onRefusal={refused}
                  onDisconnected={(revoked) => {
                    heading.current?.focus();
                    setData(
                      (current) =>
                        current && {
                          ...current,
                          connections: current.connections.filter(
                            (row) => row.id !== connection.id,
                          ),
                        },
                    );
                    setNotice(
                      revoked === false
                        ? "Disconnected locally. Remove the Earshot authorization in HubSpot; its revocation could not be confirmed."
                        : "Disconnected. Earshot removed the stored key.",
                    );
                  }}
                />
              ))}
            </ul>
          )}
          {!data.canManage && (
            <p className="text-pretty text-muted-foreground text-sm">
              Only a workspace owner can manage CRM connections.
            </p>
          )}
          {data.canManage && !data.ready && !connected && (
            <p className="text-pretty text-sm">
              This server isn’t ready to store CRM credentials. Ask your Earshot administrator to
              enable connections.
            </p>
          )}
          {needsSignIn && (
            <div className="grid justify-items-start gap-3">
              <p className="text-pretty text-sm">
                Changing a CRM connection requires a sign-in from the last five minutes. Confirm
                with your passkey or an email link.
              </p>
              <Link
                href={reauthHref("/settings/crm")}
                className={linkButton({ variant: "outline", size: "lg" })}
              >
                Confirm it’s you
              </Link>
            </div>
          )}
          {connected && canChange && data.ready && (
            <div className="border-t pt-4">
              <Button
                variant="outline"
                aria-expanded={adding}
                onClick={() => {
                  setAdding(!adding);
                  setNotice("");
                }}
              >
                {adding ? "Close connection form" : "Connect another workspace"}
              </Button>
            </div>
          )}
          {canChange && data.ready && (!connected || adding) && (
            <div className="grid gap-4">
              {connected && (
                <p className="text-sm text-muted-foreground">
                  With multiple workspaces connected, a new record needs a linked company so Earshot
                  knows where to send it.
                </p>
              )}
              <ProviderForm
                available={data.providers}
                onRefusal={refused}
                onConnected={(connection) => {
                  heading.current?.focus();
                  setData(
                    (current) =>
                      current && { ...current, connections: [...current.connections, connection] },
                  );
                  setAdding(false);
                  setNotice("Verified and connected.");
                }}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
