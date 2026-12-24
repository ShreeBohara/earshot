"use client";

import { Kbd } from "@earshot/ui/components/kbd";
import { useId } from "react";
import type { RecordOption } from "@/lib/inbox/records";
import { type PickerSearch, SearchPicker } from "../search-picker";

/** A card's record chooser, where the card has no record and corrections can be written. */
export interface RecordBinding {
  /** The likeliest few, numbered while the shortcuts are on. */
  readonly suggestions: readonly RecordOption[];
  readonly search: PickerSearch<RecordOption>;
  readonly busy: boolean;
  /** Why the last pick didn't go through. */
  readonly error: string | null;
  /** Links the card to the record: the linked card takes this one's place. */
  readonly pick: (record: RecordOption) => void;
}

/**
 * "Which record?" on a card without one: a few likely records to press, and a search over the
 * rest. A pick links the card at once, and the card comes back with that record to accept; it
 * accepts nothing itself.
 */
export function RecordChooser({
  record,
  shortcuts,
}: {
  record: RecordBinding;
  shortcuts: boolean;
}) {
  const id = useId();
  const { suggestions, search, busy, error, pick } = record;
  return (
    <fieldset
      aria-busy={busy || undefined}
      aria-labelledby={`${id}-label`}
      className="grid min-w-0 gap-1.5"
      data-slot="record-chooser"
    >
      <p id={`${id}-label`} className="font-medium text-muted-foreground text-xs">
        Which record?
      </p>
      {suggestions.length > 0 ? (
        <div className="grid gap-1.5 sm:grid-cols-2">
          {suggestions.map((option, index) => (
            <button
              key={option.id}
              type="button"
              disabled={busy}
              aria-keyshortcuts={shortcuts ? String(index + 1) : undefined}
              onClick={() => pick(option)}
              className="flex min-h-11 min-w-0 cursor-default items-center gap-2.5 rounded-lg border-2 px-3 py-1.5 text-start text-sm outline-none transition-colors hover:bg-muted/60 focus-visible:focus-ring disabled:opacity-50 motion-reduce:transition-none"
              data-record-choice=""
            >
              {shortcuts ? (
                <Kbd aria-hidden="true" className="shrink-0">
                  {index + 1}
                </Kbd>
              ) : null}
              <span className="min-w-0 flex-1">
                <span className="block text-pretty">{option.name}</span>
                <span className="block truncate text-muted-foreground text-xs">
                  <span className="sr-only">, </span>
                  {option.detail}
                </span>
              </span>
            </button>
          ))}
        </div>
      ) : null}
      <span id={`${id}-search`} className="sr-only">
        Search for a record
      </span>
      <SearchPicker
        labelledBy={`${id}-label ${id}-search`}
        describedBy={error ? `${id}-error` : undefined}
        placeholder={suggestions.length > 0 ? "Or search your CRM" : "Search your CRM"}
        emptyHeading="Records in your CRM"
        search={search}
        onPick={pick}
        disabled={busy}
      />
      {error ? (
        <p
          id={`${id}-error`}
          role="alert"
          className="text-destructive text-xs"
          data-slot="record-error"
        >
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}
