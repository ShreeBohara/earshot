/** The Tab key's first stop on a page with a header: straight to what the page is for. */
export function SkipLink() {
  return (
    <a
      href="#main"
      className="sr-only rounded-lg bg-primary font-medium text-primary-foreground text-sm focus:not-sr-only focus:fixed focus:start-4 focus:top-2.5 focus:z-50 focus:px-4 focus:py-2 focus-visible:focus-ring"
    >
      Skip to content
    </a>
  );
}
