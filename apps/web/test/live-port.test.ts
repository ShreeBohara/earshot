import { type AddressInfo, createServer } from "node:net";
import { expect, it } from "vitest";
import { portFree } from "../scripts/live-port";

it("sees a program that listens on one local address only", async () => {
  for (const host of ["127.0.0.1", "::1"]) {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    const { port } = server.address() as AddressInfo;
    expect(await portFree(port), host).toBe(false);
    await new Promise((resolve) => server.close(resolve));
    expect(await portFree(port), host).toBe(true);
  }
});
