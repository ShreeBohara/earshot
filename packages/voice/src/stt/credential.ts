// Each speech adapter may open only its fixed provider origin.
import { SttConnectError, type TempCredential, type TempCredentialProvider } from "./adapter";

/** Credentials may only enter the fixed socket endpoint belonging to their provider. */
export function providerSocketUrl(
  credential: TempCredential,
  provider: TempCredentialProvider,
  path: string,
): URL {
  const origin =
    provider === "deepgram" ? "wss://api.deepgram.com" : "wss://streaming.assemblyai.com";
  const allowedPath =
    provider === "deepgram" ? path === "/v1/listen" || path === "/v2/listen" : path === "/v3/ws";
  if (credential.provider !== provider || credential.url !== origin || !allowedPath)
    throw new SttConnectError(
      "bad_request",
      "This credential cannot be used at that socket origin.",
      { retryable: false },
    );
  return new URL(origin + path);
}
