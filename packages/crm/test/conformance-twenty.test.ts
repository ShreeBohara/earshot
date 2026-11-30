import { fileURLToPath } from "node:url";
import { runConformance } from "../src/conformance";
import { fakeTwenty } from "../src/testing";
import { TWENTY_MAX_BATCH, TWENTY_MAX_PAGE, twentyAdapter } from "../src/twenty";

const fake = fakeTwenty();
const harness = fake.harness();
const changesPageSize = 3;
const adapter = twentyAdapter({ changesPageSize });

runConformance(() => adapter, harness, {
  name: "Twenty v2.63.0, in memory",
  golden: {
    dir: fileURLToPath(new URL("./golden/twenty/", import.meta.url)),
    schema: await adapter.schema(harness.context()),
    render: { connection: harness.context().connection },
    refs: {
      company: { object: "company", id: "10000000-0000-4000-8000-000000000001", url: null },
      contact: { object: "contact", id: "10000000-0000-4000-8000-000000000002", url: null },
      deal: { object: "deal", id: "10000000-0000-4000-8000-000000000003", url: null },
    },
  },
  changesPageSize,
  limits({ url, body }) {
    const limit = new URL(url).searchParams.get("limit");
    if (limit !== null && Number(limit) > TWENTY_MAX_PAGE) return "page exceeds Twenty's limit";
    if (
      typeof body === "object" &&
      body !== null &&
      "variables" in body &&
      typeof body.variables === "object" &&
      body.variables !== null &&
      "first" in body.variables &&
      Number(body.variables.first) > TWENTY_MAX_PAGE
    ) {
      return "GraphQL page exceeds Twenty's limit";
    }
    if (Array.isArray(body) && body.length > TWENTY_MAX_BATCH)
      return "batch exceeds Twenty's limit";
    return null;
  },
  cannot: {
    actor: "a workspace API key cannot look up its own identity",
    deletes: "Twenty's default change query omits soft-deleted records",
  },
});
