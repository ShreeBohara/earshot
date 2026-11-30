import { fileURLToPath } from "node:url";
import { runConformance } from "../../src/conformance";
import { hubspotAdapter } from "../../src/hubspot";
import { connection, FakeHubSpot, fixtureSchema } from "./fixture";

const crm = new FakeHubSpot();
runConformance(() => hubspotAdapter({ pageSize: 3 }), crm, {
  name: "HubSpot 2026-09 offline HTTP",
  golden: {
    dir: fileURLToPath(new URL("../golden/hubspot/", import.meta.url)),
    schema: fixtureSchema,
    render: { connection },
  },
  cannot: {
    actor: "Account details identifies the portal only.",
    deletes: "CRM Search excludes archived objects.",
  },
  changesPageSize: 3,
  limits: (r) =>
    Number(new URL(r.url).searchParams.get("limit")) > 100 ? "excessive page size" : null,
});
