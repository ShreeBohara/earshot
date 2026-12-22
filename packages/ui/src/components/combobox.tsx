"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import { cn } from "cn";
import { SearchIcon } from "lucide-react";
import { inputClassName } from "./input";

// A text box that searches a list, on Base UI's Combobox: typing filters, the arrow keys move the
// highlight while focus stays in the box, Enter picks, Escape closes, and the roles, the active
// descendant and aria-expanded are wired up. Items are at least 32px tall, above the 24px minimum.

const Combobox = ComboboxPrimitive.Root;

function ComboboxInput({ className, ...props }: ComboboxPrimitive.Input.Props) {
  return (
    <div className="relative" data-slot="combobox-field">
      <SearchIcon
        aria-hidden="true"
        className="pointer-events-none absolute inset-y-0 start-2.5 my-auto size-4 text-muted-foreground"
      />
      <ComboboxPrimitive.Input
        data-slot="combobox-input"
        className={cn(inputClassName, "ps-8.5", className)}
        {...props}
      />
    </div>
  );
}

function ComboboxContent({
  className,
  align = "start",
  sideOffset = 6,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<ComboboxPrimitive.Positioner.Props, "align" | "sideOffset">) {
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        align={align}
        sideOffset={sideOffset}
        className="isolate z-50 outline-none"
      >
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          className={cn(
            "flex max-h-[min(20rem,var(--available-height))] w-(--anchor-width) max-w-(--available-width) origin-(--transform-origin) flex-col overflow-hidden rounded-lg bg-popover text-sm text-popover-foreground shadow-md ring-1 ring-foreground/10 outline-none duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            // Movement only when the user hasn't asked for reduced motion; otherwise just the fade.
            "motion-safe:data-open:zoom-in-95 motion-safe:data-closed:zoom-out-95",
            className,
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn("min-h-0 overflow-y-auto overscroll-contain p-1 empty:p-0", className)}
      {...props}
    />
  );
}

function ComboboxItem({ className, ...props }: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "flex min-h-8 cursor-default scroll-my-1 items-center gap-2 rounded-md px-2 py-1.5 outline-none select-none data-highlighted:bg-muted data-highlighted:text-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** A line above the list, announced politely as it changes: "Recent", "Searching…", "No match". */
function ComboboxStatus({ className, ...props }: ComboboxPrimitive.Status.Props) {
  return (
    <ComboboxPrimitive.Status
      data-slot="combobox-status"
      className={cn("px-3 pt-2 pb-1 text-muted-foreground text-xs empty:hidden", className)}
      {...props}
    />
  );
}

export { Combobox, ComboboxContent, ComboboxInput, ComboboxItem, ComboboxList, ComboboxStatus };
