import { PROVIDERS } from "@earshot/keys";
import { cn } from "@earshot/ui/lib/utils";
import { CircleCheckIcon, CircleDashedIcon, ExternalLinkIcon } from "lucide-react";
import { hasKeyFor, KEY_NEEDS, type KeyNeed, providersFor } from "@/lib/keys/needs";

/** A link to where each provider that covers `need` lists its keys. */
export function GetKeyLinks({ need, className }: { need: KeyNeed; className?: string }) {
  return (
    <span className={cn("flex flex-wrap gap-x-4 gap-y-1", className)}>
      {providersFor(need).map(({ id, keyUrl }) => (
        <a
          key={id}
          href={keyUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 rounded-sm text-sm underline underline-offset-4 outline-none focus-visible:focus-ring"
        >
          Get a key from {PROVIDERS[id].name}
          <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      ))}
    </span>
  );
}

/** The two keys a debrief needs, and which of them this device already has. */
export function DebriefNeeds({ keys }: { keys: ReadonlyArray<{ provider: string }> }) {
  return (
    <section aria-labelledby="debrief-needs" className="flex flex-col gap-3">
      <h3 id="debrief-needs" className="font-medium text-sm">
        A debrief needs two keys
      </h3>
      <ul className="grid gap-3 sm:grid-cols-2">
        {KEY_NEEDS.map(({ need, title, body }) => {
          const added = hasKeyFor(need, keys);
          const Icon = added ? CircleCheckIcon : CircleDashedIcon;
          return (
            <li key={need} className="flex gap-3 rounded-lg border bg-card p-4">
              <Icon
                aria-hidden="true"
                className={cn(
                  "mt-0.5 size-4 shrink-0",
                  added ? "text-state-synced-text" : "text-muted-foreground",
                )}
              />
              <div className="flex min-w-0 flex-col gap-1.5">
                <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
                  <span className="font-medium">{title}</span>
                  <span className="text-muted-foreground">{added ? "Added" : "Not added yet"}</span>
                </p>
                <p className="text-pretty text-muted-foreground text-sm">{body}</p>
                {added ? null : <GetKeyLinks need={need} className="pt-0.5" />}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
