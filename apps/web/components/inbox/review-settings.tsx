"use client";

import { Kbd } from "@earshot/ui/components/kbd";
import { Switch } from "@earshot/ui/components/switch";
import { useId, useState } from "react";
import { LEDGER_SHORTCUTS } from "@/lib/commitments/keys";
import { INBOX_SHORTCUTS } from "@/lib/inbox/keys";
import { useShortcutsSetting } from "./use-shortcuts-setting";

/** Each key and what it does. */
function ShortcutList({ shortcuts }: { shortcuts: typeof INBOX_SHORTCUTS }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
      {shortcuts.map((shortcut) => (
        <div key={shortcut.action} className="contents">
          <dt className="flex gap-1">
            {shortcut.keys.map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </dt>
          <dd className="text-muted-foreground">{shortcut.action}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Settings → Review's shortcuts switch (spec decision 7, WP5 step 6; WCAG 2.2 SC 2.1.4): the inbox's
 * single-key shortcuts, on by default, turned off per device. Off, no single key acts in the
 * inbox or the commitment ledger (Phase 7 WP4); every action stays a button.
 */
export function ReviewShortcutsSetting() {
  const [on, save] = useShortcutsSetting();
  const [saved, setSaved] = useState(false);
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className="grid gap-4">
      <div className="flex items-start justify-between gap-4 rounded-lg border px-4 py-3">
        <div className="grid gap-1">
          <p id={labelId} className="font-medium text-sm">
            Single-key shortcuts
          </p>
          <p id={descriptionId} className="max-w-prose text-pretty text-muted-foreground text-sm">
            J and K move between cards, A accepts, R rejects, and so on. They work only while focus
            is in the inbox’s list and not in a text field. In Commitments, X marks one kept and M
            missed. On the account pages, / jumps to the search or the question box. Turn them off
            if you use speech input, or keys that a screen reader doesn’t pass through.
          </p>
        </div>
        <Switch
          checked={on}
          onCheckedChange={(checked) => {
            save(checked);
            setSaved(true);
          }}
          aria-labelledby={labelId}
          aria-describedby={descriptionId}
          className="mt-0.5"
        />
      </div>
      <h3 className="font-medium text-sm">In the inbox</h3>
      <ShortcutList shortcuts={INBOX_SHORTCUTS} />
      <h3 className="font-medium text-sm">In Commitments</h3>
      <ShortcutList shortcuts={LEDGER_SHORTCUTS} />
      <p aria-live="polite" className="text-muted-foreground text-sm">
        {saved ? `Saved on this device: shortcuts ${on ? "on" : "off"}.` : ""}
      </p>
    </div>
  );
}
