import { cn } from "cn";
import type * as React from "react";

// Kbd is a label, not a control: it isn't focusable, isn't a target, and doesn't animate. In a
// button it's a plain, lighter letter, since the button is a key's shape already.
function Kbd({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center gap-1 rounded-sm bg-muted px-1 font-sans text-xs font-medium text-foreground select-none in-data-[slot=button]:h-auto in-data-[slot=button]:min-w-0 in-data-[slot=button]:bg-transparent in-data-[slot=button]:px-0 in-data-[slot=button]:font-normal in-data-[slot=button]:text-current in-data-[slot=tooltip-content]:bg-background/20 in-data-[slot=tooltip-content]:text-background dark:in-data-[slot=tooltip-content]:bg-background/10 [&_svg:not([class*='size-'])]:size-3",
        className,
      )}
      {...props}
    />
  );
}

function KbdGroup({ className, ...props }: React.ComponentProps<"kbd">) {
  return (
    <kbd
      data-slot="kbd-group"
      className={cn("inline-flex items-center gap-1", className)}
      {...props}
    />
  );
}

export { Kbd, KbdGroup };
