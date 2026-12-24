// The 16 debriefs nobody tunes on, d201 to d216 (debriefs/fresh/README.md): `fresh-a` and `fresh-b` in
// `SCRIPT_SETS`, each for one final check of a prompt or a rule. Only the quick check plays them. They
// have no recorded answers and no audio, so they're in neither `DEBRIEFS` nor `ALL_DEBRIEFS`, whose
// evals need both. Ids go on from the generated debriefs', which end at d200.
import d201 from "../debriefs/fresh/d201.json" with { type: "json" };
import d202 from "../debriefs/fresh/d202.json" with { type: "json" };
import d203 from "../debriefs/fresh/d203.json" with { type: "json" };
import d204 from "../debriefs/fresh/d204.json" with { type: "json" };
import d205 from "../debriefs/fresh/d205.json" with { type: "json" };
import d206 from "../debriefs/fresh/d206.json" with { type: "json" };
import d207 from "../debriefs/fresh/d207.json" with { type: "json" };
import d208 from "../debriefs/fresh/d208.json" with { type: "json" };
import d209 from "../debriefs/fresh/d209.json" with { type: "json" };
import d210 from "../debriefs/fresh/d210.json" with { type: "json" };
import d211 from "../debriefs/fresh/d211.json" with { type: "json" };
import d212 from "../debriefs/fresh/d212.json" with { type: "json" };
import d213 from "../debriefs/fresh/d213.json" with { type: "json" };
import d214 from "../debriefs/fresh/d214.json" with { type: "json" };
import d215 from "../debriefs/fresh/d215.json" with { type: "json" };
import d216 from "../debriefs/fresh/d216.json" with { type: "json" };
import { parseDebrief } from "./debriefs";
import type { DebriefScript } from "./schema";

const RAW: Readonly<Record<string, unknown>> = {
  d201,
  d202,
  d203,
  d204,
  d205,
  d206,
  d207,
  d208,
  d209,
  d210,
  d211,
  d212,
  d213,
  d214,
  d215,
  d216,
};

/** Every fresh script, in id order. */
export const FRESH_DEBRIEFS: readonly DebriefScript[] = Object.entries(RAW).map(([id, raw]) =>
  parseDebrief(raw, id, "debriefs/fresh"),
);
