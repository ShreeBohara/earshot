"use client";

import {
  Collapsible,
  CollapsiblePanel,
  CollapsibleTrigger,
} from "@earshot/ui/components/collapsible";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@earshot/ui/components/tabs";
import { ChevronRightIcon, InfoIcon } from "lucide-react";
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { CaptureLink } from "@/components/capture/link";
import { useRovingFocus } from "@/components/inbox/use-roving-focus";
import { useShortcutsSetting } from "@/components/inbox/use-shortcuts-setting";
import { linkButton } from "@/components/link-button";
import {
  type CommitmentChange,
  type SendCommitmentChange,
  sendCommitmentChange,
} from "@/lib/commitments/client";
import { GROUP_HINTS, GROUP_WORDS, LEDGER_COPY, TAB_WORDS } from "@/lib/commitments/copy";
import {
  groupLedger,
  inTab,
  LEDGER_GROUPS,
  LEDGER_TABS,
  type LedgerGroupKey,
  type LedgerTab,
} from "@/lib/commitments/groups";
import { ledgerKeyAction } from "@/lib/commitments/keys";
import type { Ledger, LedgerCommitment } from "@/lib/commitments/types";
import { type FocusTarget, focusAfterRemoval } from "@/lib/inbox/focus";
import { CommitmentRow, type CommitmentRowActions } from "./commitment-row";
import { KeptRate } from "./kept-rate";
import { useLedger } from "./use-ledger";

const OPEN_GROUPS = LEDGER_GROUPS.filter((key) => key !== "done");

/** The tab in the address, so a reload or a shared link opens it: Mine is the default, unsaid. */
function rememberTab(tab: LedgerTab) {
  const url = new URL(window.location.href);
  if (tab === "mine") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  window.history.replaceState(window.history.state, "", url);
}

/** The empty or all-done state's heading, which takes focus when the last row leaves. */
function EmptyState({
  title,
  detail,
  register,
  inboxLink,
}: {
  title: string;
  detail: string;
  register: (element: HTMLElement | null) => void;
  inboxLink: boolean;
}) {
  return (
    <div
      className="flex flex-col items-start gap-2 rounded-xl border border-dashed px-4 py-6"
      data-slot="ledger-empty"
    >
      <h2
        ref={register}
        tabIndex={-1}
        className="font-medium text-base outline-none focus-visible:focus-ring"
      >
        {title}
      </h2>
      <p className="max-w-prose text-pretty text-muted-foreground text-sm">{detail}</p>
      {inboxLink ? (
        <CaptureLink
          href="/inbox"
          className={linkButton({ variant: "outline", size: "sm", className: "mt-1 max-sm:h-9" })}
        >
          {LEDGER_COPY.openInbox}
        </CaptureLink>
      ) : null}
    </div>
  );
}

/** A group's heading: its name, how many, and what it holds where that needs saying. */
function GroupHeading({ group, count, id }: { group: LedgerGroupKey; count: number; id: string }) {
  const hint = GROUP_HINTS[group];
  return (
    <div className="flex flex-col gap-0.5">
      <h2 id={id} className="flex items-baseline gap-2 font-medium text-sm">
        {GROUP_WORDS[group]}
        <span className="font-normal text-muted-foreground">{count}</span>
      </h2>
      {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
    </div>
  );
}

/**
 * The commitment ledger (Phase 7 WP4, docs/adr/0059): what the rep and their customers promised,
 * from the debriefs the rep reviewed. Tabs for Mine, Theirs, and All; in each, Overdue, This week,
 * Later, and No date, then Done (kept, missed, or cancelled) collapsed. Each change shows at once,
 * with Undo in its toast, and Done keeps Reopen, so undo never lives only in a toast. Keys, while
 * focus is in the list and Settings → Review allows them: j and k move, x marks kept, m missed, u
 * undoes. `send` defaults to the route; stories pass their own.
 */
export function LedgerView({
  ledger,
  initialTab = "mine",
  send = sendCommitmentChange,
  doneOpen = false,
  now,
}: {
  ledger: Ledger;
  initialTab?: LedgerTab;
  send?: SendCommitmentChange;
  /** Done starts expanded (a story's). */
  doneOpen?: boolean;
  /** The clock a change is stamped with until the server answers (a story's). */
  now?: () => string;
}) {
  const [tab, setTab] = useState<LedgerTab>(initialTab);
  const [doneShown, setDoneShown] = useState(doneOpen);
  const [shortcuts] = useShortcutsSetting();
  const focusMoved = useRef(false);
  const doneId = useId();
  const groupId = useId();

  const moveFocusRef = useRef<(target: FocusTarget) => void>(() => {});
  const state = useLedger({
    initial: ledger.commitments,
    initialRates: ledger.rates,
    today: ledger.today,
    send,
    now,
    onUndone: (id) => moveFocusRef.current({ kind: "card", id }),
  });
  const { today } = ledger;

  const groups = useMemo(() => groupLedger(state.rows, today, tab), [state.rows, today, tab]);
  const openOrder = OPEN_GROUPS.map((key) => groups[key].map((row) => row.id));
  const order = doneShown ? [...openOrder, groups.done.map((row) => row.id)] : openOrder;
  const focus = useRovingFocus(order);

  /** Focus moves on now, and the flag that keeps a closing menu from taking it back clears after. */
  const moveFocus = useCallback(
    (target: FocusTarget) => {
      focusMoved.current = true;
      focus.focus(target);
      window.setTimeout(() => {
        focusMoved.current = false;
      }, 0);
    },
    [focus],
  );
  useEffect(() => {
    moveFocusRef.current = moveFocus;
  });

  /** After a change: focus stays on a row still shown here; else it goes where the inbox's would. */
  function focusAfter(id: string, before: LedgerCommitment, after: LedgerCommitment) {
    const leftOpen = before.status === "open" && after.status !== "open";
    const shown = inTab(tab, after.owner) && (after.status === "open" || doneShown);
    if (shown && !leftOpen) moveFocus({ kind: "card", id });
    else moveFocus(focusAfterRemoval(leftOpen ? openOrder : order, id));
  }

  function act(id: string, change: CommitmentChange): boolean {
    const changed = state.change(id, change);
    if (!changed) return false;
    focusAfter(id, changed.before, changed.after);
    return true;
  }

  const actions: CommitmentRowActions = {
    setStatus: (id, status) => act(id, { status }),
    setOwner: (id, owner) => act(id, { owner }),
    focused: focus.arrived,
    menuFinalFocus: () => !focusMoved.current,
  };

  function move(from: string | null, step: 1 | -1): boolean {
    const flat = order.flat();
    if (flat.length === 0) return false;
    const index = from === null ? -1 : flat.indexOf(from);
    const next =
      index < 0
        ? step === 1
          ? flat[0]
          : flat[flat.length - 1]
        : flat[Math.min(flat.length - 1, Math.max(0, index + step))];
    if (next === undefined) return false;
    moveFocus({ kind: "card", id: next });
    return true;
  }

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!shortcuts || event.defaultPrevented) return;
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
    const action = ledgerKeyAction({
      key: event.key,
      metaKey: event.metaKey,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      repeat: event.repeat,
      isComposing: event.nativeEvent.isComposing,
      target,
    });
    if (!action) return;
    const id = target.closest<HTMLElement>("[data-commitment-row]")?.dataset.commitmentId ?? null;
    let handled = false;
    if (action.kind === "move") handled = move(id, action.step);
    else if (action.kind === "status") handled = id !== null && act(id, { status: action.status });
    else {
      const undone = state.undo();
      if (undone) moveFocus({ kind: "card", id: undone });
      handled = undone !== null;
    }
    if (handled) event.preventDefault();
  };

  const counts = Object.fromEntries(
    LEDGER_TABS.map((each) => [
      each,
      state.rows.filter((row) => row.status === "open" && inTab(each, row.owner)).length,
    ]),
  ) as Record<LedgerTab, number>;
  const inThisTab =
    OPEN_GROUPS.reduce((sum, key) => sum + groups[key].length, 0) + groups.done.length;
  const openHere = inThisTab - groups.done.length;

  const renderRow = (row: LedgerCommitment) => (
    <CommitmentRow
      key={row.id}
      commitment={row}
      today={today}
      active={focus.activeId === row.id}
      shortcuts={shortcuts}
      actions={actions}
      register={focus.register}
    />
  );

  return (
    <div className="flex flex-col gap-6" data-slot="ledger" data-sending={state.sending}>
      <header className="flex flex-col gap-1">
        <h1 className="font-semibold text-2xl tracking-tight">{LEDGER_COPY.title}</h1>
        <p className="max-w-prose text-pretty text-muted-foreground text-sm">
          {LEDGER_COPY.description}
        </p>
      </header>

      {ledger.account ? (
        <p
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm"
          data-slot="ledger-filter"
        >
          <span>
            {LEDGER_COPY.filteredTo}{" "}
            <CaptureLink
              href={`/accounts/${ledger.account.id}`}
              className="font-medium underline-offset-4 outline-none hover:underline focus-visible:focus-ring"
            >
              {ledger.account.name}
            </CaptureLink>
            .
          </span>
          <CaptureLink
            href="/commitments"
            className={linkButton({ variant: "outline", size: "xs", className: "max-sm:h-8" })}
          >
            {LEDGER_COPY.showAll}
          </CaptureLink>
        </p>
      ) : null}
      {ledger.accountMissing ? (
        <p className="flex items-start gap-1.5 text-muted-foreground text-sm" role="note">
          <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {LEDGER_COPY.accountMissing}
        </p>
      ) : null}

      <KeptRate rates={state.rates} />

      <Tabs
        value={tab}
        onValueChange={(value) => {
          const next = value as LedgerTab;
          setTab(next);
          rememberTab(next);
        }}
        className="gap-4"
      >
        <TabsList aria-label={LEDGER_COPY.tabsLabel} className="h-9 max-sm:w-full">
          {LEDGER_TABS.map((each) => (
            <TabsTrigger key={each} value={each} className="px-3" data-tab={each}>
              {TAB_WORDS[each]}
              <span className="text-muted-foreground tabular-nums" data-slot="tab-count">
                {counts[each]}
                <span className="sr-only"> open</span>
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        {LEDGER_TABS.map((each) => (
          <TabsContent key={each} value={each} className="outline-none">
            {each === tab ? (
              // biome-ignore lint/a11y/noStaticElementInteractions: the list's keys (j, k, x, m, u) act on the row that holds focus; every one is also a button.
              <div className="flex flex-col gap-8" onKeyDown={onKeyDown} data-commitment-list="">
                {inThisTab === 0 ? (
                  <EmptyState
                    title={LEDGER_COPY.emptyTitle}
                    detail={
                      ledger.account
                        ? LEDGER_COPY.emptyAccount
                        : tab === "mine"
                          ? LEDGER_COPY.emptyMine
                          : tab === "theirs"
                            ? LEDGER_COPY.emptyTheirs
                            : LEDGER_COPY.emptyAll
                    }
                    register={focus.registerCaughtUp}
                    inboxLink
                  />
                ) : openHere === 0 ? (
                  <EmptyState
                    title={LEDGER_COPY.allDoneTitle}
                    detail={LEDGER_COPY.allDoneDetail}
                    register={focus.registerCaughtUp}
                    inboxLink={false}
                  />
                ) : null}

                {OPEN_GROUPS.map((key) =>
                  groups[key].length === 0 ? null : (
                    <section
                      key={key}
                      aria-labelledby={`${groupId}-${key}`}
                      className="flex flex-col gap-3"
                      data-group={key}
                    >
                      <GroupHeading
                        group={key}
                        count={groups[key].length}
                        id={`${groupId}-${key}`}
                      />
                      <div className="flex flex-col gap-3">{groups[key].map(renderRow)}</div>
                    </section>
                  ),
                )}

                {groups.done.length > 0 ? (
                  <Collapsible
                    open={doneShown}
                    onOpenChange={setDoneShown}
                    className="flex flex-col gap-3"
                    data-group="done"
                  >
                    <h2 className="font-medium text-sm">
                      <CollapsibleTrigger
                        className="min-h-8 gap-1.5 pe-2"
                        id={doneId}
                        data-slot="done-toggle"
                      >
                        <ChevronRightIcon
                          aria-hidden="true"
                          className="size-4 transition-transform group-data-[panel-open]/collapsible:rotate-90 motion-reduce:transition-none"
                        />
                        {GROUP_WORDS.done}
                        <span className="font-normal text-muted-foreground">
                          {groups.done.length}
                        </span>
                      </CollapsibleTrigger>
                    </h2>
                    <p className="-mt-2 text-muted-foreground text-xs">{GROUP_HINTS.done}</p>
                    <CollapsiblePanel className="flex flex-col gap-3" aria-labelledby={doneId}>
                      {groups.done.map(renderRow)}
                    </CollapsiblePanel>
                  </Collapsible>
                ) : null}

                {ledger.truncated ? (
                  <p className="text-muted-foreground text-xs">{LEDGER_COPY.truncated}</p>
                ) : null}
              </div>
            ) : null}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}
