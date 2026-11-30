import { test } from "vitest";
import { loopbackOrigin } from "../scripts/twenty/bootstrap";
import type { CrmContext } from "../src/adapter";
import { runConformance } from "../src/conformance";
import { liveTwentyHarness } from "../src/testing/twenty-harness";
import { TWENTY_MAX_BATCH, TWENTY_MAX_PAGE, twentyAdapter } from "../src/twenty";

const origin = process.env.EARSHOT_TWENTY_TEST_ORIGIN;
const key = process.env.EARSHOT_TWENTY_TEST_KEY;

if (origin === undefined && key === undefined) {
  test.skip("local Twenty conformance via pnpm test:twenty", () => {});
} else {
  if (!origin || !key)
    throw new Error("The local Twenty test requires both origin and fixture key");
  const changesPageSize = 3;
  const baseUrl = loopbackOrigin(origin);
  const base = liveTwentyHarness({ url: baseUrl, key });
  function localContext(inner: CrmContext): CrmContext {
    return {
      ...inner,
      fetch(request, cost) {
        if (new URL(request.url).origin !== baseUrl) {
          throw new Error("Twenty conformance request left its loopback origin");
        }
        return inner.fetch(new Request(request, { redirect: "error" }), cost);
      },
    };
  }
  const refusedContext = base.refusedContext;
  const harness = {
    ...base,
    context: () => localContext(base.context()),
    ...(refusedContext ? { refusedContext: () => localContext(refusedContext()) } : {}),
  };
  runConformance(() => twentyAdapter({ changesPageSize }), harness, {
    name: "Twenty v2.63.0 in Docker",
    changesPageSize,
    limits({ url, body }) {
      const limit = new URL(url).searchParams.get("limit");
      if (limit !== null && Number(limit) > TWENTY_MAX_PAGE) return "page exceeds Twenty's limit";
      if (Array.isArray(body) && body.length > TWENTY_MAX_BATCH)
        return "batch exceeds Twenty's limit";
      const first = (body as { variables?: { first?: number } } | null)?.variables?.first;
      if (first !== undefined && first > TWENTY_MAX_PAGE)
        return "GraphQL page exceeds Twenty's limit";
      return null;
    },
    cannot: {
      golden: "goldens are exercised separately against the deterministic Twenty fake",
      actor: "a workspace API key cannot look up its own identity",
      rateLimit: "the fixture is configured with a larger quota for conformance",
      echo: "the real service cannot be instructed to echo a credential",
      deletes: "Twenty's default change query omits soft-deleted records",
    },
  });
}
