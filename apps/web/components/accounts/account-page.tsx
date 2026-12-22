"use client";

import { useEffect, useRef, useState } from "react";
import { ACCOUNT_COPY } from "@/lib/accounts/copy";
import type { AccountView, TimelineItem, TimelinePage } from "@/lib/accounts/types";
import type { AccountCommitmentsView } from "@/lib/commitments/types";
import { AccountCommitments, AccountPeople } from "./account-aside";
import { AccountAsk } from "./account-ask";
import { AccountHeader } from "./account-header";
import { AccountTimelineSection, itemElementId, turnElementId } from "./account-timeline";

/** Whether a page of the timeline shows a turn. */
function showsTurn(items: readonly TimelineItem[], turnId: string): boolean {
  return items.some(
    (item) => item.kind === "debrief" && item.debrief.turns.some((turn) => turn.id === turnId),
  );
}

/** Fetches the page of the timeline older than `cursor`, or null if it didn't load. */
async function olderPage(accountId: string, cursor: string): Promise<TimelinePage | null> {
  try {
    const response = await fetch(
      `/api/accounts/${encodeURIComponent(accountId)}/timeline?before=${encodeURIComponent(cursor)}`,
      { headers: { accept: "application/json" }, cache: "no-store" },
    );
    return response.ok ? ((await response.json()) as TimelinePage) : null;
  } catch {
    return null;
  }
}

/**
 * An account page (Phase 7 WP3), in the page: the header, the reader, the timeline with "Load
 * older", and the people and open commitments (WP4) beside them. A citation shows its turn: older pages load
 * until the turn is on the page, then it scrolls into view (at once under reduced motion), takes
 * focus, and stays highlighted until another citation is shown.
 */
export function AccountPage({
  view,
  commitments,
  scripted,
}: {
  view: AccountView;
  /** The account's open commitments (Phase 7 WP4). */
  commitments: AccountCommitmentsView | null;
  scripted: boolean;
}) {
  const accountId = view.account.id;
  const [items, setItems] = useState(view.timeline.items);
  const [older, setOlder] = useState(view.timeline.older);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [focusOn, setFocusOn] = useState<{ readonly elementId: string; readonly seq: number }>();
  const busy = useRef(false);
  const seq = useRef(0);

  useEffect(() => {
    if (!focusOn) return;
    const element = document.getElementById(focusOn.elementId);
    if (!element) return;
    // Read when it scrolls, so a later change of the setting never scrolls again.
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center" });
    element.focus({ preventScroll: true });
  }, [focusOn]);

  /** Loads older pages until `done` says the timeline holds what's wanted, or none are left. */
  async function loadUntil(done: (items: readonly TimelineItem[]) => boolean) {
    let shown = items;
    let cursor = older;
    let first: TimelineItem | undefined;
    while (cursor && !done(shown)) {
      const page = await olderPage(accountId, cursor);
      if (!page) {
        setError(ACCOUNT_COPY.olderFailed);
        break;
      }
      first ??= page.items[0];
      shown = [...shown, ...page.items];
      cursor = page.older;
    }
    setItems(shown);
    setOlder(cursor);
    return { shown, first };
  }

  async function loadOlder() {
    if (busy.current || !older) return;
    busy.current = true;
    setLoading(true);
    setError(null);
    const before = items.length;
    const { first } = await loadUntil((shown) => shown.length > before);
    busy.current = false;
    setLoading(false);
    // Focus moves to the first older item, so it never drops to the page with the button.
    if (first) setFocusOn({ elementId: itemElementId(first), seq: ++seq.current });
  }

  async function showTurn(turnId: string) {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    const wanted = (shown: readonly TimelineItem[]) => showsTurn(shown, turnId);
    if (!wanted(items)) setLoading(true);
    const { shown } = await loadUntil(wanted);
    busy.current = false;
    setLoading(false);
    if (!wanted(shown)) return;
    setHighlighted(turnId);
    setFocusOn({ elementId: turnElementId(turnId), seq: ++seq.current });
  }

  return (
    <div className="flex flex-col gap-10">
      <AccountHeader account={view.account} />
      <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <AccountAsk
            accountId={accountId}
            accountName={view.account.name}
            sources={view.sources}
            asOf={view.asOf}
            scripted={scripted}
            onShow={(turnId) => void showTurn(turnId)}
          />
          <AccountTimelineSection
            items={items}
            highlighted={highlighted}
            hasOlder={older !== null}
            loading={loading}
            error={error}
            onLoadOlder={() => void loadOlder()}
          />
        </div>
        <aside aria-label="About this account" className="flex min-w-0 flex-col gap-10">
          <AccountPeople people={view.people} />
          <AccountCommitments accountId={accountId} view={commitments} />
        </aside>
      </div>
    </div>
  );
}
