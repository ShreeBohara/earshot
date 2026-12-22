"use client";

import { Button } from "@earshot/ui/components/button";
import { Building2Icon, XIcon } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useRef } from "react";
import type { AccountMatch } from "@/lib/accounts/types";
import type { CaptureAccount } from "@/lib/capture/accounts";
import { fetchAccountSearch, type SearchAccounts } from "../accounts/use-account-search";
import { type PickerItem, type PickerSearch, SearchPicker } from "../search-picker";

const itemOf = ({ id, name, domain }: AccountMatch): PickerItem => ({ id, name, detail: domain });

/**
 * Which account the call was with, asked before the debrief starts: a search that opens on the
 * recent accounts, usable by keyboard alone. Leaving it empty is how to skip it. The chosen account
 * takes the box's place until it's removed.
 */
export function AccountPicker({
  recent,
  value,
  onChange,
  disabled = false,
  search = fetchAccountSearch,
}: {
  recent: readonly AccountMatch[];
  value: CaptureAccount | null;
  onChange: (account: CaptureAccount | null) => void;
  disabled?: boolean;
  /** The search: the web route, unless a story passes another. */
  search?: SearchAccounts;
}) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  /** Focus follows a choice made here, so it never falls to the page with the control that left. */
  const moved = useRef(false);
  const chosen = value?.id ?? null;
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    root.current?.querySelector<HTMLElement>("input, button")?.focus();
  }, [chosen]);
  const find = useCallback<PickerSearch<PickerItem>>(
    async (query, signal) => {
      if (query === "") return recent.map(itemOf);
      const found = await search(query, signal);
      return found ? found.accounts.map(itemOf) : null;
    },
    [recent, search],
  );
  const choose = (account: CaptureAccount | null) => {
    moved.current = true;
    onChange(account);
  };

  return (
    <div ref={root} className="grid gap-2 sm:max-w-md" data-slot="account-picker">
      <div className="flex items-baseline justify-between gap-3">
        <span id={`${id}-label`} className="font-medium text-sm leading-none">
          Which account was this call with?
        </span>
        <span className="text-muted-foreground text-xs">Optional</span>
      </div>
      {value ? (
        <div
          className="flex min-h-10 items-center gap-2.5 rounded-lg border bg-muted/50 ps-3 pe-1"
          data-slot="chosen-account"
        >
          <Building2Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-medium text-sm">{value.name}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${value.name}`}
            disabled={disabled}
            onClick={() => choose(null)}
          >
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      ) : (
        <SearchPicker
          labelledBy={`${id}-label`}
          describedBy={`${id}-hint`}
          placeholder="Search accounts"
          emptyHeading="Recent accounts"
          search={find}
          onPick={(item) => choose({ id: item.id, name: item.name })}
          disabled={disabled}
          className="h-10"
        />
      )}
      <p id={`${id}-hint`} className="text-pretty text-muted-foreground text-xs">
        {value
          ? "Names you say are matched to this account's people and deals first."
          : "Earshot then matches names to its people and deals first. Leave it empty to skip."}
      </p>
    </div>
  );
}
