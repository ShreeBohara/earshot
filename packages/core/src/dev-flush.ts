// Private transport for the local Worker queue and the development web process.
import { z } from "zod";
export const DEV_FLUSH_PATH = "/api/internal/dev-flush";
export const DEV_FLUSH_BYTES = 512 * 1024;
export const DEV_FLUSH_EVENTS = 64;
const tenant = { sessionId: z.uuid(), userId: z.string().min(1).max(128), workspaceId: z.uuid() };
const event = z.strictObject({
  id: z.uuid(),
  seq: z.int().nonnegative(),
  type: z.string().min(1).max(128),
  schemaVersion: z.int().positive(),
  ts: z.iso.datetime({ offset: true }),
  payload: z.record(z.string(), z.unknown()),
});
export const DevFlushCall = z.discriminatedUnion("op", [
  z.strictObject({
    ...tenant,
    op: z.literal("append"),
    expected: z.int().min(-1),
    events: z.array(event).min(1).max(DEV_FLUSH_EVENTS),
  }),
  z.strictObject({
    ...tenant,
    op: z.literal("ids"),
    from: z.int().nonnegative(),
    count: z.int().min(1).max(5000),
  }),
  z.strictObject({ ...tenant, op: z.literal("start") }),
]);
export type DevFlushCall = z.infer<typeof DevFlushCall>;
export function localFlushOrigin(raw: string | undefined): string | null {
  try {
    const url = new URL(raw ?? "");
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      url.protocol === "http:" &&
      raw === url.origin
      ? url.origin
      : null;
  } catch {
    return null;
  }
}
const utf8 = new TextEncoder();
function requestBytes(timestamp: string, body: string) {
  return utf8.encode(`earshot.dev-flush.v1\nPOST\n${DEV_FLUSH_PATH}\n${timestamp}\n${body}`);
}
const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g) ?? [], (v) => Number.parseInt(v, 16));
function signingKey(secret: string) {
  if (!/^[0-9a-f]{64}$/.test(secret)) throw new Error("Invalid development flush signing key");
  return crypto.subtle.importKey("raw", bytes(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);
}
export async function signDevFlush(body: string, secret: string, timestamp: string) {
  const digest = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    requestBytes(timestamp, body),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verifyDevFlush(
  body: string,
  secret: string,
  timestamp: string,
  signature: string,
  now: number,
) {
  if (
    !/^\d{13}$/.test(timestamp) ||
    Math.abs(now - Number(timestamp)) > 60_000 ||
    !/^[0-9a-f]{64}$/.test(signature)
  )
    return false;
  return crypto.subtle.verify(
    "HMAC",
    await signingKey(secret),
    bytes(signature),
    requestBytes(timestamp, body),
  );
}
function receiptBytes(requestSignature: string, status: number, body: string) {
  return utf8.encode(`earshot.dev-flush.receipt.v1\n${requestSignature}\n${status}\n${body}`);
}
export async function signDevReceipt(
  requestSignature: string,
  status: number,
  body: string,
  secret: string,
) {
  const digest = await crypto.subtle.sign(
    "HMAC",
    await signingKey(secret),
    receiptBytes(requestSignature, status, body),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function verifyDevReceipt(
  requestSignature: string,
  status: number,
  body: string,
  signature: string,
  secret: string,
) {
  return (
    /^[0-9a-f]{64}$/.test(signature) &&
    crypto.subtle.verify(
      "HMAC",
      await signingKey(secret),
      bytes(signature),
      receiptBytes(requestSignature, status, body),
    )
  );
}

export async function readDevFlushBody(
  request: Pick<Request, "body" | "headers">,
): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > DEV_FLUSH_BYTES) return null;
  if (!request.body) return "";
  const chunks = [],
    reader = request.body.getReader();
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > DEV_FLUSH_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(all);
}
