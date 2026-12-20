import { describe, expect, it } from "vitest";
import { calendarKeyContext, calendarMasterKey, DEV_CALENDAR_MASTER_KEY } from "../src/calendar";
import { generateMasterKey, openSecret, sealSecret } from "../src/vault";

const feed = {
  workspaceId: "2f0e4d2a-0000-4000-8000-000000000001",
  userId: "user-1",
  feedId: "6b1c3c52-0000-4000-8000-000000000001",
};
// Built at run time, so no address is ever written down.
const address = () => `https://calendar.example/private-${crypto.randomUUID()}/basic.ics`;

describe("calendar addresses", () => {
  it("seals an address under the CRM master key, bound to its feed", async () => {
    const master = await calendarMasterKey(
      { EARSHOT_CRM_MASTER_KEY: generateMasterKey() },
      { development: false },
    );
    if (master === null) throw new Error("no key");
    const secret = address();
    const sealed = await sealSecret(master, secret, calendarKeyContext(feed));
    expect(new TextDecoder().decode(sealed.ciphertext)).not.toContain("calendar.example");
    expect(await openSecret(master, sealed, calendarKeyContext(feed))).toBe(secret);
    for (const other of [
      { ...feed, feedId: "6b1c3c52-0000-4000-8000-000000000002" },
      { ...feed, userId: "user-2" },
      { ...feed, workspaceId: "2f0e4d2a-0000-4000-8000-000000000002" },
    ]) {
      await expect(openSecret(master, sealed, calendarKeyContext(other))).rejects.toThrow();
    }
  });

  it("falls back to the development key in development only", async () => {
    const dev = await calendarMasterKey({}, { development: true });
    expect(dev).not.toBeNull();
    expect(await calendarMasterKey({ EARSHOT_CRM_MASTER_KEY: " " }, { development: false })).toBe(
      null,
    );
    expect(
      await calendarMasterKey(
        { EARSHOT_CRM_MASTER_KEY: DEV_CALENDAR_MASTER_KEY },
        { development: true },
      ),
    ).not.toBeNull();
  });

  it("refuses the development key outside development, and a malformed key, without quoting either", async () => {
    for (const value of [DEV_CALENDAR_MASTER_KEY, "not-a-key"]) {
      const result = calendarMasterKey({ EARSHOT_CRM_MASTER_KEY: value }, { development: false });
      await expect(result).rejects.toThrow(/EARSHOT_CRM_MASTER_KEY/);
      await result.catch((error: Error) => expect(error.message).not.toContain(value));
    }
  });

  it("keeps a different context from the CRM's", () => {
    expect(calendarKeyContext(feed)).toBe(
      JSON.stringify(["earshot:calendar:v1", feed.workspaceId, feed.userId, feed.feedId]),
    );
  });
});
