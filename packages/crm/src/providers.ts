import { attioAdapter } from "./attio";
import { hubspotAdapter } from "./hubspot";
import { twentyAdapter } from "./twenty";
export const externalAdapters = {
  hubspot: hubspotAdapter(),
  attio: attioAdapter(),
  twenty: twentyAdapter(),
};
