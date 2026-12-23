import { createHash, generateKeyPairSync, randomBytes, sign as signData } from "node:crypto";
import type { Auth } from "@/lib/auth/server";
import { authRequest, cookiesFrom, ORIGIN } from "./harness";

const b64url = (bytes: Uint8Array | Buffer) => Buffer.from(bytes).toString("base64url");

/** A software authenticator holding one passkey: a P-256 key made for the test. */
export function softwarePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  // COSE_Key, CBOR-encoded: {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
  const coseKey = Buffer.concat([
    Buffer.from([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20]),
    Buffer.from(jwk.x ?? "", "base64url"),
    Buffer.from([0x22, 0x58, 0x20]),
    Buffer.from(jwk.y ?? "", "base64url"),
  ]);
  const credentialId = b64url(randomBytes(16));

  return {
    /** The `passkey` row a user has once they registered it. */
    row(userId: string) {
      return {
        id: `pk-${credentialId}`,
        name: "Laptop",
        publicKey: coseKey.toString("base64"),
        userId,
        credentialID: credentialId,
        counter: 0,
        deviceType: "singleDevice",
        backedUp: false,
        transports: "internal",
        createdAt: new Date(),
      };
    },

    /** Signs in with it through the real handler, and returns the final answer. */
    async signIn(auth: Auth, userId: string, origin = ORIGIN): Promise<Response> {
      const options = await auth.handler(
        authRequest("/passkey/generate-authenticate-options", { origin }),
      );
      if (!options.ok) throw new Error(`generate-authenticate-options answered ${options.status}`);
      const { challenge } = (await options.json()) as { challenge: string };
      const clientDataJSON = Buffer.from(
        JSON.stringify({ type: "webauthn.get", challenge, origin, crossOrigin: false }),
      );
      const authenticatorData = Buffer.concat([
        createHash("sha256").update(new URL(origin).hostname).digest(), // the RP id
        Buffer.from([0x05]), // user present and verified
        Buffer.from([0, 0, 0, 1]), // sign count
      ]);
      const signature = signData(
        "sha256",
        Buffer.concat([authenticatorData, createHash("sha256").update(clientDataJSON).digest()]),
        privateKey,
      );
      return auth.handler(
        authRequest("/passkey/verify-authentication", {
          origin,
          cookie: cookiesFrom(options),
          body: {
            response: {
              id: credentialId,
              rawId: credentialId,
              type: "public-key",
              response: {
                authenticatorData: b64url(authenticatorData),
                clientDataJSON: b64url(clientDataJSON),
                signature: b64url(signature),
                userHandle: b64url(Buffer.from(userId)),
              },
              clientExtensionResults: {},
              authenticatorAttachment: "platform",
            },
          },
        }),
      );
    },
  };
}
