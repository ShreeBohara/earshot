import { errorCode } from "@/lib/error-code";
import { linkButton } from "./link-button";
import { StandaloneMessage } from "./page-message";

// Every error page says the same, and nothing about the error but its number (lib/error-code.ts).
export const ERROR_TITLE = "Something went wrong";
export const ERROR_WORDS = "This page didn’t load. Try again in a moment.";

export function ErrorNote({ error }: { error: unknown }) {
  const code = errorCode(error);
  if (!code) return null;
  return (
    <p className="max-w-prose text-pretty text-muted-foreground text-xs">
      If it keeps happening, tell the person who runs this Earshot, and give them this code:{" "}
      <span className="font-mono">{code}</span>
    </p>
  );
}

/**
 * For a page outside the signed-in ones, and for when the layout around everything breaks. "Try
 * again" is a link to this same address, so all of it works without a script.
 */
export function StandaloneErrorMessage({ error }: { error: unknown }) {
  return (
    <StandaloneMessage
      alert
      title={ERROR_TITLE}
      actions={
        // biome-ignore lint/a11y/useValidAnchor: an empty address is this same page, query and all.
        <a href="" className={linkButton({ size: "lg" })}>
          Try again
        </a>
      }
      note={<ErrorNote error={error} />}
    >
      {ERROR_WORDS}
    </StandaloneMessage>
  );
}
