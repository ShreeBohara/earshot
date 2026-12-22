"use client";

import { Button } from "@earshot/ui/components/button";
import { cn } from "@earshot/ui/lib/utils";
import { MenuIcon, XIcon } from "lucide-react";
import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { CaptureLink } from "./capture/link";

/** A page the header can't show at every width. */
export interface NavMenuLink {
  readonly href: string;
  readonly label: string;
  /**
   * The width the header shows it from (sm: 640 px, md: 768 px); below it, it's in this menu.
   * Without one, it's always in the menu.
   */
  readonly shownFrom?: "sm" | "md";
}

/** Hidden in the menu from the width the header shows the link itself. */
const HIDDEN_FROM = { sm: "sm:hidden", md: "md:hidden" } as const;

/** Whether an element is laid out (not hidden by a breakpoint's display: none). */
function shown(element: HTMLElement): boolean {
  return element.getClientRects().length > 0;
}

/**
 * The header's menu for the pages it has no room for (Phase 7 WP4): below 640 px it holds Home,
 * Accounts, Commitments, and Replay demo; up to 768 px, Home and Replay demo; from there the
 * header shows them all and the button is gone. A disclosure, not an ARIA menu: a button with
 * `aria-expanded` that shows a list of links. Opening it moves focus to the first link; Escape
 * closes it and puts focus back on the button, as does choosing a link (the header stays as the
 * page changes); a click or focus outside closes it. Every target is at least 32 px.
 */
export function MainNavMenu({
  links,
  className,
}: {
  links: readonly NavMenuLink[];
  /** The header hides the button from the width it shows every link (`md:hidden`). */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const first = [...(panel.current?.querySelectorAll<HTMLElement>("a") ?? [])].find(shown);
    first?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault();
    close(true);
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape closes the disclosure from its button or any of its links.
    <div
      ref={root}
      className={cn("relative", className)}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (open && next instanceof Node && !event.currentTarget.contains(next)) setOpen(false);
      }}
      data-slot="main-nav-menu"
    >
      <Button
        ref={button}
        type="button"
        variant="ghost"
        size="icon"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label="More pages"
        onClick={() => setOpen((was) => !was)}
        className="text-muted-foreground"
      >
        {open ? <XIcon aria-hidden="true" /> : <MenuIcon aria-hidden="true" />}
      </Button>
      <div
        ref={panel}
        id={panelId}
        hidden={!open}
        className="absolute end-0 top-full z-50 mt-2 w-52 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      >
        <ul className="flex flex-col">
          {links.map((link) => (
            <li key={link.href} className={link.shownFrom && HIDDEN_FROM[link.shownFrom]}>
              <CaptureLink
                href={link.href}
                onClick={() => close(true)}
                className="flex min-h-9 items-center rounded-md px-3 text-sm outline-none hover:bg-muted focus-visible:focus-ring"
              >
                {link.label}
              </CaptureLink>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
