import { cn } from "@earshot/ui/lib/utils";

/** Earshot's mark: a plug in its socket. It says nothing the name beside it doesn't. */
export function Mark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 25 25" className={cn("size-[0.84em] shrink-0", className)}>
      <circle cx="12.5" cy="12.5" r="10" fill="none" stroke="currentColor" strokeWidth="5" />
      <circle cx="12.5" cy="12.5" r="4.9" className="fill-cord" />
    </svg>
  );
}

/** The mark and the name, as they stand in a header. */
export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cn("headline flex w-fit items-center gap-2 text-2xl leading-none", className)}>
      <Mark /> Earshot
    </span>
  );
}
