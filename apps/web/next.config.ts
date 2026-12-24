import { initOpenNextCloudflareForDev } from "@opennextjs/cloudflare";
import type { NextConfig } from "next";
import { MODE } from "./lib/auth/mode";
import { headerRules } from "./lib/security/headers";

const nextConfig: NextConfig = {
  // OpenNext bundles the standalone output; `build:worker` reuses turbo's cached `next build`.
  output: "standalone",
  reactCompiler: true,
  // The security headers. A page's Content Security Policy comes from proxy.ts (docs/adr/0074).
  headers: async () => headerRules(MODE),
  // Cache Components stays off until OpenNext marks it stable (docs/adr/0010).
  transpilePackages: [
    "@earshot/ui",
    // Only its lens files (`@earshot/agent/recap/lenses`): the recap's labels. Never the AI SDK.
    "@earshot/agent",
    "@earshot/core",
    "@earshot/db",
    "@earshot/demo-crm",
    "@earshot/events",
    "@earshot/keys",
    "@earshot/understanding",
    "@earshot/voice",
  ],
  // `next dev` without DATABASE_URL runs PGlite in process (lib/db/dev.ts). Loaded by Node rather
  // than bundled, because it reads its WebAssembly and extension files at run time. Production
  // builds never import it.
  serverExternalPackages: ["@electric-sql/pglite", "@electric-sql/pglite-pgvector"],
  turbopack: {
    rules: {
      // Event logs import as strings (the replay demo bundles its fixture; no filesystem at run time).
      "*.jsonl": { type: "text" },
      // So does Markdown: /pilot shows docs/pilot/consent.md word for word.
      "*.md": { type: "text" },
    },
  },
};

export default nextConfig;

// Gives `next dev` access to the Cloudflare bindings declared in wrangler.jsonc.
initOpenNextCloudflareForDev();
