import { LoaderCircleIcon } from "lucide-react";

/** Says that a page is on its way. It waits a moment first, so a quick page doesn't flicker. */
export function LoadingMessage() {
  return (
    <p
      role="status"
      className="fade-in flex animate-in items-center gap-2 fill-mode-backwards text-muted-foreground text-sm delay-300 duration-150"
    >
      <LoaderCircleIcon aria-hidden="true" className="size-4 motion-safe:animate-spin" />
      Loading…
    </p>
  );
}
