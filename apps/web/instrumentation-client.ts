// Next.js runs this in the browser before the app's own code.
import { config } from "zod/v4/core";

// Zod speeds up object schemas with `new Function`, and tries it out as the first one is built. The
// Content Security Policy refuses that (docs/adr/0074). Zod copes, but the browser would report a
// violation on every page, and a real one would be lost among them. So Zod is told not to try.
config({ jitless: true });
