// Each speech adapter may open only the sockets its provider has in the shared address list, which
// are also the only ones the pages' Content Security Policy lets a browser open (docs/adr/0074).
import { providerEndpoints } from "@earshot/core/provider-endpoints";
import { SttConnectError, type TempCredential, type TempCredentialProvider } from "./adapter";

/** Credentials may only enter the fixed socket endpoint belonging to their provider. */
export function providerSocketUrl(
  credential: TempCredential,
  provider: TempCredentialProvider,
  path: string,
): URL {
  const address = `${credential.url}${path}`;
  if (
    credential.provider !== provider ||
    !address.startsWith("wss://") ||
    !providerEndpoints(provider).includes(address)
  )
    throw new SttConnectError(
      "bad_request",
      "This credential cannot be used at that socket origin.",
      { retryable: false },
    );
  return new URL(address);
}
