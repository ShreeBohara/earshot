"use client";

import {
  Combobox,
  ComboboxContent,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxStatus,
} from "@earshot/ui/components/combobox";
import { useEffect, useRef, useState } from "react";

/** How long typing must pause before the search is asked. */
export const SEARCH_PICKER_DEBOUNCE_MS = 200;

/** One thing to pick: its name, and what tells it from another of the same name. */
export interface PickerItem {
  readonly id: string;
  readonly name: string;
  readonly detail: string | null;
}

/** The items for a query, the empty one included (what shows on opening); null when it failed. */
export type PickerSearch<Item extends PickerItem> = (
  query: string,
  signal: AbortSignal,
) => Promise<readonly Item[] | null>;

interface Answer<Item> {
  readonly query: string;
  readonly items: readonly Item[] | null;
}

/** The popup's one line: what the list is, or why it's empty. */
function statusLine(
  answer: Answer<unknown> | null,
  query: string,
  emptyHeading: string,
): string | null {
  if (answer === null || answer.query !== query) return "Searching…";
  if (answer.items === null) return "The search didn't work. Try again in a moment.";
  if (answer.items.length === 0) {
    return query === "" ? "Type a name to search." : `Nothing matches “${query}”.`;
  }
  return query === "" ? emptyHeading : null;
}

/**
 * A box that searches as you type and takes one pick, by pointer or keyboard alone: the capture
 * screen's account and a card's record. It holds no choice itself: `onPick` gets it, and the box
 * empties. Each query cancels the one before, and its last answer stays up until the next arrives.
 */
export function SearchPicker<Item extends PickerItem>({
  id,
  labelledBy,
  describedBy,
  placeholder,
  emptyHeading,
  search,
  onPick,
  disabled = false,
  className,
}: {
  id?: string;
  labelledBy: string;
  describedBy?: string;
  placeholder: string;
  /** What the list is before anything is typed: "Recent accounts". */
  emptyHeading: string;
  search: PickerSearch<Item>;
  onPick: (item: Item) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<Answer<Item> | null>(null);
  const query = text.trim();
  const latest = useRef(search);
  useEffect(() => {
    latest.current = search;
  }, [search]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const settle = (items: readonly Item[] | null) => {
      if (!controller.signal.aborted) setAnswer({ query, items });
    };
    const timer = setTimeout(
      () => {
        latest.current(query, controller.signal).then(settle, () => settle(null));
      },
      query === "" ? 0 : SEARCH_PICKER_DEBOUNCE_MS,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, query]);

  const items = answer?.items ?? [];
  const settled = answer !== null && answer.query === query;
  return (
    <Combobox<Item>
      items={items}
      filter={null}
      value={null}
      inputValue={text}
      open={open}
      onOpenChange={setOpen}
      onInputValueChange={(next, details) => {
        // Picking would write the item's name into the box, which the pick empties instead.
        if (details.reason !== "item-press") setText(next);
      }}
      onValueChange={(item, details) => {
        // Enter waits for the query as it stands: it mustn't take the last query's first match. A
        // click names the row it lands on, so it counts even while the next answer loads.
        if (item !== null && !settled && details.event.type === "keydown") {
          details.cancel();
          return;
        }
        if (item === null) return;
        setText("");
        setOpen(false);
        onPick(item);
      }}
      itemToStringLabel={(item) => item.name}
      isItemEqualToValue={(a, b) => a.id === b.id}
      autoHighlight
      openOnInputClick
      disabled={disabled}
    >
      <ComboboxInput
        id={id}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        placeholder={placeholder}
        spellCheck={false}
        maxLength={100}
        className={className}
      />
      <ComboboxContent>
        <ComboboxStatus>{statusLine(answer, query, emptyHeading)}</ComboboxStatus>
        <ComboboxList>
          {(item: Item) => (
            <ComboboxItem key={item.id} value={item}>
              <span className="min-w-0 flex-1">
                <span className="block truncate">{item.name}</span>
                {item.detail ? (
                  <span className="block truncate text-muted-foreground text-xs">
                    <span className="sr-only">, </span>
                    {item.detail}
                  </span>
                ) : null}
              </span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
