import { fileURLToPath } from "node:url";
import { attioAdapter } from "../../src/attio";
import { runConformance } from "../../src/conformance";
import { connection, FakeAttio, goldenSchema } from "./fixture";

const fake = new FakeAttio();
runConformance(() => attioAdapter({ pageSize: 3 }), fake, {
  name: "Attio v2 offline HTTP",
  changesPageSize: 3,
  golden: {
    dir: fileURLToPath(new URL("../golden/attio/", import.meta.url)),
    render: { connection },
    schema: goldenSchema,
  },
  cannot: {
    actor: "Workspace tokens identify the grant author, not an acting user.",
    deletes: "Full scans expose current records only.",
  },
  limits: (r) =>
    Number(new URL(r.url).searchParams.get("limit")) > 100 ? "page limit exceeded" : null,
});
