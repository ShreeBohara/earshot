"use client";

import { Input } from "@earshot/ui/components/input";
import { Kbd } from "@earshot/ui/components/kbd";
import { MicIcon } from "lucide-react";
import {
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { CaptureLink as Link } from "@/components/capture/link";
import { useShortcutsSetting } from "@/components/inbox/use-shortcuts-setting";
import { linkButton } from "@/components/link-button";
import {
  ACCOUNTS_COPY,
  debriefWord,
  noMatches,
  openDealWords,
  type PastListSearch,
  shownCount,
  truncatedCount,
} from "@/lib/accounts/copy";
import { searchAccounts } from "@/lib/accounts/search";
import type { AccountList, AccountMatch, AccountRow } from "@/lib/accounts/types";
import { LocalTime } from "./local-time";
import { fetchAccountSearch, type SearchAccounts, useAccountSearch } from "./use-account-search";
import { useSlashShortcut } from "./use-slash";

/** The row's columns from 640 px up: account, open deal, last debrief, debriefs. */
const COLUMNS =
  "sm:grid-cols-[minmax(0,2fr)_minmax(0,1.6fr)_minmax(0,1.1fr)_4.5rem] sm:items-center sm:gap-x-4";

/**
 * One account, the whole row a link. Its name is its words, with the column headings (shown above
 * the rows from 640 px up) said too: "Acme Dynamics, acme-dynamics.example. Open deal: Contract
 * sent · $10,450. Last debrief Feb 23, 2027. 6 debriefs". So what the row shows is what a screen
 * reader says (WCAG 2.5.3), and the stops fall between its columns.
 */
function AccountRowLink({ row }: { row: AccountRow }) {
  const deal = openDealWords(row.deal);
  const named = row.deal !== null && deal !== "Open deal";
  return (
    <li>
      <Link
        href={`/accounts/${row.id}`}
        className={`grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 rounded-lg px-3 py-3 outline-none transition-colors duration-150 hover:bg-muted focus-visible:focus-ring motion-reduce:transition-none ${COLUMNS}`}
        data-slot="account-row"
      >
        <span className="col-span-2 min-w-0 sm:col-span-1">
          <span className="block truncate font-medium">
            {row.name}
            <Stop>{row.domain ? "," : "."}</Stop>
          </span>
          {row.domain ? (
            <span className="block truncate text-muted-foreground text-xs">
              {row.domain}
              <Stop>.</Stop>
            </span>
          ) : null}
        </span>
        <span className="col-span-2 min-w-0 truncate text-sm sm:col-span-1">
          {named ? <span className="sr-only">Open deal: </span> : null}
          {deal}
          <Stop>.</Stop>
        </span>
        <span className="min-w-0 truncate text-muted-foreground text-sm">
          {row.lastDebriefAt ? (
            <>
              <span className="sm:sr-only">Last debrief </span>
              <LocalTime iso={row.lastDebriefAt} format="day" />
            </>
          ) : (
            ACCOUNTS_COPY.never
          )}
          <Stop>.</Stop>
        </span>
        {/* With no debriefs, "No debriefs yet" has said it: the 0 is for the eye. */}
        <span
          aria-hidden={row.debriefs === 0 || undefined}
          className="text-end text-muted-foreground text-sm tabular-nums"
        >
          {row.debriefs.toLocaleString("en-US")}
          <span className="sm:sr-only"> {debriefWord(row.debriefs)}</span>
        </span>
      </Link>
    </li>
  );
}

/**
 * A company the search past the list found: its name and domain, a link to its page. The list
 * holds every account the viewer has a debrief in, so none of these has one.
 */
function MatchRowLink({ match }: { match: AccountMatch }) {
  return (
    <li>
      <Link
        href={`/accounts/${match.id}`}
        className="block rounded-lg px-3 py-3 outline-none transition-colors duration-150 hover:bg-muted focus-visible:focus-ring motion-reduce:transition-none"
        data-slot="account-match"
      >
        <span className="block truncate font-medium">
          {match.name}
          <Stop>{match.domain ? "," : "."}</Stop>
        </span>
        {match.domain ? (
          <span className="block truncate text-muted-foreground text-xs">
            {match.domain}
            <Stop>.</Stop>
          </span>
        ) : null}
      </Link>
    </li>
  );
}

/** Punctuation only a screen reader gets: a pause between a row's columns. */
function Stop({ children }: { children: string }) {
  return <span className="sr-only">{children}</span>;
}

/** Where to go when no debrief is about an account yet: the sample histories, or a debrief. */
function StartActions({ samples }: { samples: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      {samples}
      <Link href="/capture" className={linkButton({ variant: "ghost", size: "sm" })}>
        <MicIcon aria-hidden="true" data-icon="inline-start" />
        {ACCOUNTS_COPY.capture}
      </Link>
    </div>
  );
}

export interface AccountsListProps {
  readonly list: AccountList;
  /** The samples button, or nothing when a CRM is connected. */
  readonly samples?: ReactNode;
  /** The search past the list: the web route, unless a story passes another. */
  readonly searchPast?: SearchAccounts;
}

/**
 * /accounts (Phase 7 WP3): the workspace's companies, searchable as you type, most recent
 * activity first, every row a link to its account page. With no companies it offers the sample
 * account histories and a debrief; with companies but no debriefs about any, it offers them above
 * the list. When the workspace holds more companies than the list, a pause in typing searches the
 * rest on the server, and the companies it finds follow the list's own matches.
 */
export function AccountsList({
  list,
  samples,
  searchPast = fetchAccountSearch,
}: AccountsListProps) {
  const [query, setQuery] = useState("");
  const deferred = useDeferredValue(query);
  const shown = useMemo(() => searchAccounts(list.accounts, deferred), [list.accounts, deferred]);
  const past = useAccountSearch(query, list.truncated, searchPast);
  const found = past.state === "found" ? past.accounts : null;
  // What the search past the list found that the list doesn't hold, below the list's own matches.
  const extras = useMemo(() => {
    if (found === null) return [];
    const listed = new Set(list.accounts.map((row) => row.id));
    return found.filter((match) => !listed.has(match.id));
  }, [found, list.accounts]);
  const search = useRef<HTMLInputElement>(null);
  const [shortcuts] = useShortcutsSetting();
  useSlashShortcut(search, shortcuts);
  const id = useId();
  const anyDebriefs = list.accounts.some((row) => row.debriefs > 0);
  const pastState: PastListSearch =
    past.state === "found" ? (past.more ? "more" : "found") : past.state;
  const count = list.truncated
    ? truncatedCount(shown.length + extras.length, list.total, pastState)
    : shownCount(shown.length, list.accounts.length);
  // No match says so only once nothing past the list can match either.
  const none =
    shown.length === 0 && (!list.truncated || (past.state === "found" && extras.length === 0));

  // When the samples arrive (the empty state or the callout goes), focus moves to the search, so
  // it never drops to the page with the button that had it.
  const started = useRef(anyDebriefs);
  useEffect(() => {
    if (anyDebriefs && !started.current) search.current?.focus();
    started.current = anyDebriefs;
  }, [anyDebriefs]);

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        <h1 className="font-serif text-4xl tracking-tight">{ACCOUNTS_COPY.title}</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">{ACCOUNTS_COPY.description}</p>
      </header>

      {list.accounts.length === 0 ? (
        <section
          aria-labelledby={`${id}-empty`}
          className="flex flex-col gap-3 rounded-xl border border-dashed p-6"
          data-slot="accounts-empty"
        >
          <h2 id={`${id}-empty`} className="font-medium text-base">
            {ACCOUNTS_COPY.emptyTitle}
          </h2>
          <p className="max-w-prose text-pretty text-muted-foreground text-sm">
            {ACCOUNTS_COPY.emptyDetail}
          </p>
          <StartActions samples={samples} />
        </section>
      ) : (
        <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4">
          <h2 id={`${id}-heading`} className="sr-only">
            Companies
          </h2>
          {!anyDebriefs ? (
            <div
              className="flex flex-col gap-3 rounded-xl border border-dashed p-4"
              data-slot="accounts-start"
            >
              <p className="max-w-prose text-pretty text-muted-foreground text-sm">
                None of your debriefs is about these accounts yet. Load months of sample debriefs on
                four of them, or debrief a call.
              </p>
              <StartActions samples={samples} />
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-search`} className="font-medium text-sm">
              {ACCOUNTS_COPY.searchLabel}
            </label>
            <Input
              ref={search}
              id={`${id}-search`}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-describedby={`${id}-hint`}
              aria-keyshortcuts={shortcuts ? "/" : undefined}
              autoComplete="off"
              spellCheck={false}
              className="h-10 sm:max-w-sm"
            />
            <p id={`${id}-hint`} className="text-muted-foreground text-xs">
              {ACCOUNTS_COPY.searchHint}
              {shortcuts ? (
                <>
                  {" "}
                  Press <Kbd>/</Kbd> to jump here.
                </>
              ) : null}
            </p>
          </div>
          <p
            role="status"
            // A truncated list's count can take two lines on a phone: they're kept, so the rows
            // don't move as the search past the list answers.
            className={`text-muted-foreground text-sm ${list.truncated ? "min-h-10 sm:min-h-5" : "min-h-5"}`}
            data-slot="accounts-count"
          >
            {count}
          </p>
          {none ? (
            <p
              className="rounded-xl border border-dashed p-6 text-center text-muted-foreground text-sm"
              data-slot="accounts-none"
            >
              {noMatches(query)}
            </p>
          ) : shown.length > 0 ? (
            <div className="flex flex-col gap-2">
              <div
                aria-hidden="true"
                className={`hidden px-4 text-muted-foreground text-xs sm:grid ${COLUMNS}`}
              >
                <span>Account</span>
                <span>Open deal</span>
                <span>Last debrief</span>
                <span className="text-end">Debriefs</span>
              </div>
              <ul
                aria-labelledby={`${id}-heading`}
                className="flex flex-col gap-1 rounded-xl border bg-card p-1 text-card-foreground"
              >
                {shown.map((row) => (
                  <AccountRowLink key={row.id} row={row} />
                ))}
              </ul>
            </div>
          ) : null}
          {extras.length > 0 ? (
            <section
              aria-labelledby={`${id}-more`}
              className="flex flex-col gap-2"
              data-slot="accounts-more"
            >
              <h3 id={`${id}-more`} className="px-4 font-medium text-sm">
                {ACCOUNTS_COPY.moreMatches}
              </h3>
              <ul
                aria-labelledby={`${id}-more`}
                className="flex flex-col gap-1 rounded-xl border bg-card p-1 text-card-foreground"
              >
                {extras.map((match) => (
                  <MatchRowLink key={match.id} match={match} />
                ))}
              </ul>
            </section>
          ) : null}
        </section>
      )}
    </div>
  );
}
