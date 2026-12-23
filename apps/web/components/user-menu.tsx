"use client";

import { Button } from "@earshot/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuLinkItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@earshot/ui/components/dropdown-menu";
import { toast } from "@earshot/ui/components/toast";
import { KeyRoundIcon, LogOutIcon, SettingsIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { signOut } from "@/app/actions/session";
import {
  clearBrowserClips,
  forgetBrowserClipsOwner,
  signOutClearingClips,
} from "@/lib/evidence/browser";
import { savedKeys } from "@/lib/keys/saved";
import { useCaptureController } from "./capture/session-provider";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts.at(-1)] : [parts[0]];
  return (
    letters
      .map((part) => part?.[0] ?? "")
      .join("")
      .toUpperCase() || "?"
  );
}

/**
 * The header's account menu: who's signed in, Settings, and Sign out. Signing out leaves nothing of
 * the debriefs' audio on this device (Phase 5 WP9): capture stops, every evidence clip and its key
 * are deleted, then the sign-out runs.
 *
 * The person's saved AI keys stay for the next time they sign in here, closed to everybody else
 * (ADR-0073). When this browser holds any, a second way out removes them first, for a computer
 * other people use. If they can't be removed, nobody is signed out: the person should know.
 */
export function UserMenu({
  viewerId,
  name,
  email,
}: {
  viewerId: string;
  name: string;
  email: string;
}) {
  const [signingOut, startSignOut] = useTransition();
  const [hasKeys, setHasKeys] = useState(false);
  const capture = useCaptureController();

  async function lookForKeys() {
    try {
      const keys = await (await savedKeys.of(viewerId))?.list();
      setHasKeys(keys !== undefined && keys.length > 0);
    } catch {
      setHasKeys(false);
    }
  }

  function leave({ removeKeys }: { removeKeys: boolean }) {
    startSignOut(async () => {
      if (removeKeys && !(await savedKeys.removeAll(viewerId))) {
        toast.add({
          type: "error",
          title: "Your keys couldn’t be removed",
          description: "You’re still signed in. Try again, or remove them in Settings → Keys.",
        });
        return;
      }
      await signOutClearingClips({
        stopCapture: () => capture.dispose(),
        clearClips: () => clearBrowserClips(),
        forgetOwner: () => {
          forgetBrowserClipsOwner();
          savedKeys.close();
        },
        signOut,
      });
    });
  }

  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) void lookForKeys();
      }}
    >
      <DropdownMenuTrigger
        render={<Button variant="outline" size="icon" className="rounded-full font-medium" />}
        aria-label={`Account menu for ${name}`}
      >
        <span aria-hidden="true" className="text-xs">
          {initials(name)}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            <span className="block truncate font-medium text-foreground">{name}</span>
            <span className="block truncate">{email}</span>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLinkItem closeOnClick render={<Link href="/settings/account" />}>
          <SettingsIcon aria-hidden="true" />
          Settings
        </DropdownMenuLinkItem>
        <DropdownMenuItem disabled={signingOut} onClick={() => leave({ removeKeys: false })}>
          <LogOutIcon aria-hidden="true" />
          {signingOut ? "Signing out…" : "Sign out"}
        </DropdownMenuItem>
        {hasKeys && (
          <DropdownMenuItem disabled={signingOut} onClick={() => leave({ removeKeys: true })}>
            <KeyRoundIcon aria-hidden="true" />
            Sign out and remove my keys
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
