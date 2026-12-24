// Which kind of build this is. No imports, so proxy.ts and next.config.ts can read it cheaply.

/** `development` is `next dev` only. Every built bundle, previews included, is `production`. */
export type Mode = "development" | "production";

export const MODE: Mode = process.env.NODE_ENV === "development" ? "development" : "production";

/** Whether a URL's hostname is this machine, which may use plain http even outside development. */
export function isLoopback(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}
