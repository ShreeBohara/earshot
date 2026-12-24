import type { ReactNode } from "react";
import { linkButton } from "./link-button";

type Message = {
  title: string;
  /** What happened, in a sentence or two. */
  children: ReactNode;
  /** The ways to go on from here: links and buttons. */
  actions?: ReactNode;
  /** Small print, under everything else. */
  note?: ReactNode;
  /** Something broke, so the message is read out as it appears. */
  alert?: boolean;
};

/** What a signed-in page says when it has nothing else to show. The header stays above it. */
export function PageMessage({ title, children, actions, note, alert }: Message) {
  return (
    <div className="flex flex-col items-start gap-4">
      <div role={alert ? "alert" : undefined} className="flex flex-col gap-4">
        <h1 className="font-serif text-4xl tracking-tight">{title}</h1>
        <p className="max-w-prose text-pretty text-muted-foreground">{children}</p>
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
      {note}
    </div>
  );
}

/**
 * The same on a page of its own, with the way home on it. Its links are plain ones that load a new
 * page: they have to work when Earshot's scripts don't, and after an error a fresh start is safer.
 */
export function StandaloneMessage({ title, children, actions, note, alert }: Message) {
  return (
    <main
      id="main"
      className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-8 px-6 py-16"
    >
      <div className="flex flex-col gap-3">
        <a
          href="/"
          className="w-fit rounded-sm font-mono text-muted-foreground text-xs uppercase tracking-wider outline-none hover:text-foreground focus-visible:focus-ring"
        >
          Earshot
        </a>
        <div role={alert ? "alert" : undefined} className="flex flex-col gap-3">
          <h1 className="text-balance font-serif text-5xl tracking-tight">{title}</h1>
          <p className="text-pretty text-muted-foreground">{children}</p>
        </div>
      </div>
      <div className="flex flex-col gap-2">
        {actions}
        <a
          href="/"
          className={linkButton({ variant: actions ? "outline" : "default", size: "lg" })}
        >
          Go to the home page
        </a>
      </div>
      {note}
    </main>
  );
}
