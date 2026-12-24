import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import ts from "typescript";

/** The key store as it was before keys had owners, kept word for word for these tests. */
const OLD_STORE = path.join(
  import.meta.dirname,
  "../../../../packages/keys/test/support/device-store-v1.ts",
);

/**
 * Saves a key in this browser with the code that did it before keys had owners (ADR-0073). Use it
 * on a signed-out page: the signed-in app opens the keys itself.
 */
export async function saveKeyTheOldWay(
  page: Page,
  key: { provider: string; label: string; secret: string },
): Promise<void> {
  const { outputText } = ts.transpileModule(await readFile(OLD_STORE, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext },
  });
  const store = outputText
    .replace(/^import .*$/m, "const last4 = (secret) => secret.slice(-4);")
    .replace(/^export /gm, "");
  await page.evaluate(
    `(async (key) => {
      ${store}
      const opened = await DeviceKeyStore.open();
      await opened.put(key.provider, key.label, key.secret);
    })(${JSON.stringify(key)})`,
  );
}
