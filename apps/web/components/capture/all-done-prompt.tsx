import { Button } from "@earshot/ui/components/button";
import { Kbd } from "@earshot/ui/components/kbd";
import { cn } from "@earshot/ui/lib/utils";
import { CheckIcon, MicOffIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { AllDoneReason } from "@/lib/capture/all-done";

export interface AllDone {
  readonly reason: AllDoneReason;
  /** Listening has paused; until then the rep can simply talk on. */
  readonly paused: boolean;
  /** The rep has said something in this debrief. */
  readonly heardAnything: boolean;
}

function copyFor({ reason, paused, heardAnything }: AllDone): { title: string; body: string } {
  if (!heardAnything) {
    return {
      title: "Still there?",
      body: "Earshot heard nothing for a minute, so it stopped listening.",
    };
  }
  if (paused) {
    return {
      title: "All done?",
      body: "Earshot stopped listening. End the debrief, or carry on where you left off.",
    };
  }
  return {
    title: "All done?",
    body:
      reason === "said"
        ? "End the debrief, or just keep talking."
        : "It’s been quiet for a while. End the debrief, or just keep talking.",
  };
}

/**
 * Hands-free, and the debrief looks finished (ADR 0062): ending it is the main button, and one
 * click or Space goes on. It never takes the focus, since the rep may be on a card; if it goes
 * away with the focus inside, `onFocusLost` finds the focus a new place.
 */
export function AllDonePrompt({
  allDone,
  onEnd,
  onContinue,
  onFocusLost,
  className,
}: {
  allDone: AllDone;
  onEnd: () => void;
  onContinue: () => void;
  onFocusLost?: () => void;
  className?: string;
}) {
  const section = useRef<HTMLElement>(null);
  const focusLost = useRef(onFocusLost);
  useLayoutEffect(() => {
    focusLost.current = onFocusLost;
  }, [onFocusLost]);
  useLayoutEffect(() => {
    const element = section.current;
    return () => {
      if (element?.contains(document.activeElement)) focusLost.current?.();
    };
  }, []);

  const { title, body } = copyFor(allDone);
  const Icon = allDone.paused ? MicOffIcon : CheckIcon;
  const end = (
    <Button
      size="lg"
      variant={allDone.heardAnything ? "default" : "outline"}
      className="flex-1 px-4 sm:flex-none"
      onClick={onEnd}
    >
      End debrief
    </Button>
  );
  const goOn = (
    <Button
      size="lg"
      variant={allDone.heardAnything ? "outline" : "default"}
      className="flex-1 px-4 sm:flex-none"
      aria-keyshortcuts="Space"
      onClick={onContinue}
    >
      {allDone.paused ? "Keep listening" : "Not yet"}
    </Button>
  );
  return (
    <section
      ref={section}
      aria-label={title}
      data-slot="all-done"
      className={cn(
        "flex flex-col gap-4 rounded-xl border border-foreground/20 bg-card p-5 text-card-foreground shadow-sm motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 motion-safe:animate-in motion-safe:duration-200 sm:flex-row sm:items-center",
        className,
      )}
    >
      <span
        aria-hidden="true"
        className="hidden size-10 shrink-0 items-center justify-center rounded-full bg-muted sm:flex"
      >
        <Icon className="size-5" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <h2 className="font-medium text-lg leading-tight">{title}</h2>
        <p className="text-pretty text-muted-foreground text-sm">{body}</p>
        <p className="hidden text-muted-foreground text-xs sm:block">
          <Kbd>Esc</Kbd> ends it · <Kbd>Space</Kbd> goes on
        </p>
      </div>
      <div className="flex shrink-0 gap-2">
        {allDone.heardAnything ? (
          <>
            {end}
            {goOn}
          </>
        ) : (
          <>
            {goOn}
            {end}
          </>
        )}
      </div>
    </section>
  );
}

/**
 * The same, for a screen reader. Always on the page while a debrief runs, and empty until there's
 * something to say: a live region added with its words in it often goes unread.
 */
export function AllDoneStatus({
  allDone,
  keys,
}: {
  allDone: AllDone | null;
  /** The keys that work here: the docked bar has no Escape. */
  keys: "screen" | "dock";
}) {
  let text = "";
  if (allDone) {
    const { title, body } = copyFor(allDone);
    const go = allDone.paused ? "Press Space to keep listening" : "Press Space for not yet";
    text = `${title} ${body} ${go}${keys === "screen" ? ", or Escape to end the debrief" : ""}.`;
  }
  return (
    <p role="status" className="sr-only" data-slot="all-done-status">
      {text}
    </p>
  );
}
