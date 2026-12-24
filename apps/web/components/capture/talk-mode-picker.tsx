"use client";

import { cn } from "@earshot/ui/lib/utils";
import type { CaptureMode } from "@earshot/voice";
import { MicIcon, RadioIcon } from "lucide-react";
import { useId } from "react";
import { TALK_MODE_COPY } from "@/lib/capture/talk-mode";

const MODES = [
  { mode: "push_to_talk", icon: MicIcon },
  { mode: "hands_free", icon: RadioIcon },
] as const;

/**
 * How the debrief will listen, said and changed before it starts (ADR 0065): it opens on the last
 * way used on this device, and hands-free listens with no press. Two radios, so arrow keys move
 * between them, and a screen reader hears what each does with its name.
 */
export function TalkModePicker({
  value,
  onChange,
  disabled = false,
}: {
  value: CaptureMode;
  onChange: (mode: CaptureMode) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <fieldset
      disabled={disabled}
      className="grid min-w-0 gap-2 sm:max-w-md"
      data-slot="talk-mode-picker"
    >
      <legend className="mb-2 font-medium text-sm leading-tight">{TALK_MODE_COPY.question}</legend>
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
        {MODES.map(({ mode, icon: Icon }) => (
          <label
            key={mode}
            className={cn(
              "flex h-8 items-center justify-center gap-2 rounded-md border border-transparent text-muted-foreground text-sm transition-colors has-focus-visible:focus-ring motion-reduce:transition-none",
              "has-checked:bg-primary has-checked:font-medium has-checked:text-primary-foreground",
              disabled
                ? "cursor-not-allowed"
                : "cursor-pointer not-has-checked:hover:text-foreground",
            )}
          >
            <input
              type="radio"
              name={id}
              value={mode}
              checked={value === mode}
              onChange={() => onChange(mode)}
              aria-describedby={`${id}-${mode}`}
              className="sr-only"
            />
            <Icon aria-hidden="true" className="size-4 shrink-0" />
            {TALK_MODE_COPY.options[mode].name}
          </label>
        ))}
      </div>
      {MODES.map(({ mode }) => (
        <p
          key={mode}
          id={`${id}-${mode}`}
          hidden={value !== mode}
          className="text-pretty text-muted-foreground text-xs"
        >
          {TALK_MODE_COPY.options[mode].line}
        </p>
      ))}
    </fieldset>
  );
}
