import { defineConfig, devices } from "@playwright/test";

const webOrigin = "http://localhost:3111";
const edgeOrigin = "http://localhost:8797";

if (
  !process.env.EARSHOT_TWENTY_TEST_KEY ||
  !process.env.EARSHOT_TWENTY_RECORDING ||
  process.env.BASE_URL
)
  throw new Error("Run this gate with the disposable local Twenty fixture");
const env = {
  EARSHOT_TWENTY_TEST_KEY: "",
  EARSHOT_TWENTY_RECORDING: "",
  EARSHOT_CRM_MASTER_KEY: process.env.EARSHOT_CRM_MASTER_KEY ?? "",
  EARSHOT_TWENTY_ORIGINS: process.env.EARSHOT_TWENTY_ORIGINS ?? "",
};
export default defineConfig({
  testDir: "./e2e/twenty",
  workers: 1,
  retries: 0,
  timeout: 420_000,
  reporter: "list",
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: webOrigin,
    permissions: ["microphone"],
    launchOptions: {
      args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    },
    trace: "off",
    screenshot: "off",
    video: "off",
  },
  webServer: [
    {
      command:
        "mkdir -p .data/e2e && pnpm exec earshot-voice-assets public && pnpm exec next dev --port 3111 2>&1 | tee .data/e2e/dev-server.log",
      url: `${webOrigin}/sign-in`,
      timeout: 180_000,
      env: {
        ...env,
        BETTER_AUTH_URL: webOrigin,
        EDGE_DEV_URL: edgeOrigin,
        CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      },
      reuseExistingServer: false,
    },
    {
      command:
        "node ../../scripts/dev-edge.mjs src/e2e.ts --port 8797 --var WEB_ORIGIN:http://localhost:3111",
      url: `${edgeOrigin}/v1/e2e/scenario`,
      env: { EARSHOT_TWENTY_TEST_KEY: "", WRANGLER_SEND_METRICS: "false" },
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
