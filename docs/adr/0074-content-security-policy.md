# ADR 0074. A page runs only Earshot's scripts and calls only the services in use

## Status

Accepted (2026-12-23). It amends ADR-0002, ADR-0029, ADR-0036 and ADR-0039.

## Context

A person's AI keys and evidence clips are kept in the browser, where any script on Earshot's pages can use them. Earshot sent no security headers. So a script that got into a page, through a field we show wrongly or a bad dependency, would have run and could have sent the keys anywhere.

## Decision

- **Everything is refused unless it's on a list.** `apps/web/lib/security/policy.ts` is the Content Security Policy: Earshot's own scripts, styles, fonts and images, the voice detector's WebAssembly, and calls to Earshot, the edge Worker's socket and the AI providers people can use. Nothing loads from another site, and no other site can frame a page.
- **An inline script needs this response's nonce.** Next.js writes inline scripts into every page. `proxy.ts` makes a random value for each response, Next puts it on its own scripts, and the browser runs no others. That avoids `'unsafe-inline'` for scripts.
- **So no page is built ahead of time.** A nonce is good for one response. `/demo`, `/pilot`, `/design` and the not-found page were built ahead, and are now rendered per visit, `/demo` from data prepared once. The Worker build fails if a page is built ahead, because its scripts would be refused. The one exception is `/_global-error`, Next's own page for when it can't show anything else. Next always builds it ahead, in its own words, and it works without scripts.
- **One list of provider addresses.** `packages/core/src/provider-endpoints.ts` holds every address a browser may call. The code that calls a provider and the policy both read it, so a provider added later works in both or in neither. The policy allows each exact address, not the provider's whole site, so a script couldn't use a file upload there, for example. Only providers that are offered are allowed. Cloudflare's AI Gateway isn't, because nothing in the app calls it.
- **The other headers, on every response:** only Earshot may use the microphone, and nothing may use the camera, location, screen or USB; no other site may frame a page, load our files or keep hold of our window; the browser doesn't guess file types; other sites don't learn which page a link was on; and a built Earshot is https only, for a year.
- **Three places send them,** because OpenNext answers in three ways. `next.config.ts` covers pages and API routes, `proxy.ts` the policy of a page and its own redirects, and `public/_headers` the static files, which Cloudflare serves without running the Worker. A test keeps the last one the same as the first. An API answer or a file opened as a page can run and load nothing.
- **Every browser test fails when a page breaks its own policy.** Specs import `test` from `apps/web/e2e/support/test.ts`, and a lint rule keeps it that way.

## Considered

- **Hashes instead of a nonce.** Pages could stay static. Next.js offers it only as an experiment, and it can't cover an inline script that differs per visit, which every signed-in page has.
- **`'strict-dynamic'`,** which Next's guide uses. It lets any script that runs load others from any site. We load from one.
- **Leaving prefetched pages out,** as that guide suggests. A browser can keep a prefetched page and show it, and it would have no policy.
- **An address for browsers to report violations to.** It would be a public route that strangers can write to. Worth adding with real users, along with a limit on it.

## What stays open

- **A script that does run can still use the keys.** The policy stops one that gets into a page. It doesn't stop a bad dependency in our own bundle, which is one of our scripts. Such a script can call the allowed providers on the person's key, and it can still send data out by leaving the page for another site.
- **Inline styles are allowed.** The components set them. A style from an attacker could change how a page looks. It can't load anything from another site.
- **`next dev` allows `eval`,** which React's development build uses. A built Earshot doesn't.
- **Nobody is told about a violation** on a real person's browser, only in tests and in that browser's console.
- **Scripts that Cloudflare adds.** It can put its own into a page, for Web Analytics for example. The policy refuses that one, because it comes from another site. It's off, and turning it on means adding it here.
- **No Trusted Types.** They would also check the places where a string becomes markup, and React's own scripts would need a policy first.

## Consequences

- A page costs the Worker some work on every visit. [Measured below](#measured)
- Pages now depend on `proxy.ts`, whose support OpenNext calls experimental (ADR-0010). If it stopped running, pages would open without a policy. The browser tests that run against each deploy check for one.
- A provider that isn't offered can't be called. A key saved for one can still be removed, but not checked again.
- Zod compiles its checks with `new Function` when it can, and tries once per page. `apps/web/instrumentation-client.ts` tells it not to, or every page would log a violation.
- A signed-out visitor to an account's page now comes back to it after signing in, because every page gets the header that remembers it.

## Measured

Checked on 2026-12-23 with a production build of both Workers in Cloudflare's local simulator, not on Cloudflare itself. Chrome resolved the providers' names to a stand-in on the same machine. So the pages called the real addresses with their own requests and sockets, and the policy judged them.

- **Two whole debriefs, no violation.** One with Nova-3 and Groq, by keyboard and then hands-free, with the second witness on. One with Flux and Claude, hands-free. Between them they called all eight provider addresses on the list. "Continue with Google" still left for Google, and 13 more pages opened. Every response had the headers.
- **The same run fails when the policy is wrong.** Without the edge Worker's or Deepgram's address, no words arrive. Without `'wasm-unsafe-eval'`, words still arrive, because the provider ends the turns. But the voice detector never starts, so hands-free never lets go of the socket when it's quiet, and the page says that the detector didn't load. A quick look would have missed that one.
- **Rendering per visit costs little.** One visit to `/demo` is 5 requests and 58 ms of processing. It was 52 to 68 ms when the page was built ahead. After 1,500 visits to `/demo` and 1,300 to `/pilot` under Workers' 128 MB limit, memory in use was steady at about 87 MB.

## Tests

`apps/web/e2e/security-headers.spec.ts` acts as the attacker in a real browser: an inline script, an inline handler, a script, an image, a beacon and a form for another site, and a call to an address the provider list doesn't have are all refused. Every listed address and the voice detector's files still work. It opens real sockets to the edge Worker and the speech provider, because Playwright's stand-in for a socket never asks the policy. It also runs against a deployed copy.

`apps/web/test/security-policy.test.ts` fails when somebody adds a provider and forgets the policy: when people can pick one that isn't offered, or when an outside address appears in the code that isn't on the list or marked as one that no page calls. `security-headers.test.ts` and `proxy.test.ts` hold the other headers, `packages/core/test/provider-endpoints.test.ts` the addresses, and `check-worker-bundle.test.ts` the check for pages built ahead.
