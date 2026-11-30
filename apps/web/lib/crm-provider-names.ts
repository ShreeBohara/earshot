import type { CrmProvider } from "@earshot/core";

export const CRM_PROVIDER_NAMES = {
  demo: "Demo CRM",
  twenty: "Twenty",
  hubspot: "HubSpot",
  attio: "Attio",
} as const satisfies Record<CrmProvider, string>;
