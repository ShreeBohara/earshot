// The Content Security Policy: what an Earshot page may run, load and call (docs/adr/0074).
//
// A person's AI keys are saved in the browser, where any script on any page of this origin could
// read them. The policy is the second line of defence, for a script that gets into a page despite
// the first (React's escaping): the browser won't run it, and what does run can only call Earshot
// and the AI providers.
//
// Everything is refused unless it's listed, so a new need starts with a line here. proxy.ts puts
// the policy on every page, and runs this for each one, so it has no heavy imports.
import { providerEndpoints } from "@earshot/core/provider-endpoints";
import type { Mode } from "../auth/mode";
import { OFFERED_PROVIDERS } from "../keys/offered";
import { type EdgeEnv, readEdgeOrigin } from "../voice/edge-origin";

type Directive = readonly [name: string, ...sources: string[]];

const serialize = (directives: readonly Directive[]) =>
  directives.map((directive) => directive.join(" ")).join("; ");

/**
 * The edge Worker's origin, for the session socket. With a missing or unusable setting there's none
 * to allow: pages still open, and the session route is what refuses a debrief and says why.
 */
function edgeSources(env: EdgeEnv, mode: Mode): readonly string[] {
  try {
    return [readEdgeOrigin(env, mode)];
  } catch {
    return [];
  }
}

export interface PagePolicyOptions {
  /** This response's own random value. Inline scripts run only if they carry it. */
  readonly nonce: string;
  readonly env: EdgeEnv;
  readonly mode: Mode;
}

/** The policy of a page. */
export function pagePolicy({ nonce, env, mode }: PagePolicyOptions): string {
  return serialize([
    ["default-src", "'none'"],
    // Next.js puts the nonce on its own inline scripts, and finds it in the first directive whose
    // name starts with "script-src": this one has to come before `script-src-attr`.
    [
      "script-src",
      // No other site, ever. `'strict-dynamic'` would let a running script load one from anywhere.
      "'self'",
      `'nonce-${nonce}'`,
      // The hands-free voice detector is WebAssembly. This allows that, and not `eval`.
      "'wasm-unsafe-eval'",
      // React's development build rebuilds server stack traces with `eval`.
      ...(mode === "development" ? ["'unsafe-eval'"] : []),
    ],
    ["script-src-attr", "'none'"],
    // Inline styles stay allowed: the components set them. With no other site to load anything
    // from, a style can change how a page looks, but can't send anything out.
    ["style-src", "'self'", "'unsafe-inline'"],
    ["img-src", "'self'"],
    ["font-src", "'self'"],
    [
      "connect-src",
      "'self'",
      ...OFFERED_PROVIDERS.flatMap(({ id }) => providerEndpoints(id)),
      ...edgeSources(env, mode),
    ],
    // Falls back to `script-src`, not to `default-src`, so it has to be said.
    ["worker-src", "'none'"],
    // These three have no fallback either.
    ["base-uri", "'none'"],
    ["form-action", "'self'"],
    ["frame-ancestors", "'none'"],
  ]);
}

/**
 * The policy of everything that isn't a page: API answers and static files. Opened as if one were a
 * page, it can run, load and call nothing.
 */
export const DATA_POLICY = serialize([
  ["default-src", "'none'"],
  ["base-uri", "'none'"],
  ["form-action", "'none'"],
  ["frame-ancestors", "'none'"],
]);
