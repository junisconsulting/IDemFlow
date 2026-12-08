/**
 * Base64 for binary files the browser carries in JSON: the customer logo in
 * a settings export and as a Graph mail attachment (`contentBytes`).
 */

/** Encode bytes as Base64, in chunks so a large file cannot overflow the call stack. */
export function bytesToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Decode Base64 back to bytes. Throws on a string that is not Base64. */
export function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
