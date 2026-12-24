/** The request header proxy.ts hands a page its nonce in. It overwrites whatever a client sent. */
export const NONCE_HEADER = "x-nonce";

/** 128 random bits for one response, in base64: nobody can guess the next one from the last. */
export function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}
