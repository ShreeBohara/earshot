"use client";

import { Button } from "@earshot/ui/components/button";
import { useEffect, useRef, useTransition } from "react";
import { CaptureLink as Link } from "./capture/link";
import { ERROR_TITLE, ERROR_WORDS, ErrorNote } from "./error-message";
import { linkButton } from "./link-button";
import { PageMessage } from "./page-message";

/** The page where somebody last asked for another try. */
let askedOn: string | null = null;

/**
 * For a signed-in page. A debrief may be running in the layout around it, so nothing here loads a
 * new page: that would end the debrief.
 */
export function AppErrorMessage({ error, retry }: { error: unknown; retry: () => void }) {
  const [retrying, startRetry] = useTransition();
  const button = useRef<HTMLButtonElement>(null);

  // When another try fails too, React makes this message anew, and the button that was pressed is
  // gone. The new one takes over the keyboard, unless it has gone somewhere else by now.
  useEffect(() => {
    if (askedOn === location.pathname && document.activeElement === document.body)
      button.current?.focus();
    askedOn = null;
  }, []);

  return (
    <PageMessage
      alert
      title={ERROR_TITLE}
      actions={
        <>
          <Button
            ref={button}
            aria-disabled={retrying || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => {
              if (retrying) return;
              askedOn = location.pathname;
              startRetry(retry);
            }}
          >
            {retrying ? "Trying again…" : "Try again"}
          </Button>
          <Link href="/home" className={linkButton({ variant: "outline" })}>
            Go to Home
          </Link>
        </>
      }
      note={<ErrorNote error={error} />}
    >
      {ERROR_WORDS}
    </PageMessage>
  );
}
