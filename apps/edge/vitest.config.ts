import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const wrangler = { configPath: "./wrangler.jsonc" };

export default defineConfig({
  test: {
    projects: [
      {
        // The Worker's routes, config, and Queue consumer, inside workerd with the bindings from
        // wrangler.jsonc. Each file gets its own storage.
        extends: true,
        plugins: [cloudflareTest({ wrangler })],
        test: { name: "worker", include: ["test/*.test.ts"] },
      },
      {
        // SessionDO over real WebSockets. WebSockets to Durable Objects don't work with per-file
        // storage isolation, so these files share one runtime, one at a time (each test uses its
        // own session). The entry wires cassette extraction and a recording flush sink.
        extends: true,
        plugins: [cloudflareTest({ main: "./test/sessions/worker.ts", wrangler })],
        test: {
          name: "sessions",
          include: ["test/sessions/**/*.test.ts"],
          isolate: false,
          maxWorkers: 1,
          fileParallelism: false,
          // Runs after the other projects, which share group 0, since its worker count differs.
          sequence: { groupOrder: 1 },
        },
      },
      {
        // The sync outbox (Phase 6 WP3): the real SyncWorkflow and ConnectionDO, run by the
        // Workflows engine and inspected with the plugin's introspection, over the outbox's world
        // in memory and MemoryCrm (no Postgres or CRM reaches workerd's tests). The entry swaps
        // those in; the Workflow's binding is wrangler.jsonc's.
        extends: true,
        plugins: [cloudflareTest({ main: "./test/sync/worker.ts", wrangler })],
        test: { name: "sync", include: ["test/sync/**/*.test.ts"] },
      },
      {
        // The flush consumer and the sync checks against Postgres compiled to WebAssembly, with
        // every migration: the same code the Worker runs, minus workerd.
        extends: true,
        test: { name: "node", include: ["test/node/**/*.test.ts"], environment: "node" },
      },
    ],
  },
});
