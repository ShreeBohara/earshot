"use client";

import { createContext, type ReactNode, use, useEffect, useState } from "react";
import { KEYS_OPEN_FOR, savedKeys } from "@/lib/keys/saved";

const SavedKeysContext = createContext<string | null>(null);

/**
 * Whose saved AI keys the pages inside may use: the signed-in person's (lib/keys/saved.ts;
 * ADR-0073), until another tab signs out or somebody else signs in there.
 *
 * It sits in `(app)/layout.tsx` and opens the keys as the app opens, whichever page that is, so
 * keys saved before keys had owners go to the person signed in then.
 */
export function SavedKeysProvider({
  viewerId,
  children,
}: {
  viewerId: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(true);
  useEffect(() => {
    // A page that needs the keys says so itself when they can't be read.
    savedKeys.of(viewerId).catch(() => {});
    const onStorage = (event: StorageEvent) => {
      // A null key is `localStorage.clear()`.
      if (event.key === KEYS_OPEN_FOR || event.key === null) setOpen(savedKeys.isOpenFor(viewerId));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [viewerId]);
  return <SavedKeysContext value={open ? viewerId : null}>{children}</SavedKeysContext>;
}

/**
 * The person whose saved keys this page may use. Null where nobody is signed in, and on a page left
 * open after this browser stopped being theirs.
 */
export function useKeysPerson(): string | null {
  return use(SavedKeysContext);
}
