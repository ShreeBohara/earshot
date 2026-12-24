const NUMBER = /^\d{1,20}$/;

/**
 * The number that Next.js gives an error on the server. It writes the same number beside the error
 * in the server's log, so somebody can pass it on and whoever runs this Earshot can look it up.
 *
 * It's the only part of an error a page may show. The message can quote a query, an address or what
 * a person typed: Next hides a server's message on a built copy, but not one from the browser.
 */
export function errorCode(error: unknown): string | null {
  if (!(error instanceof Error) || !("digest" in error)) return null;
  const { digest } = error;
  return typeof digest === "string" && NUMBER.test(digest) ? digest : null;
}
