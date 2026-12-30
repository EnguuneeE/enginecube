import { hashString } from '../engine/anticheat';

/**
 * SHA-256 via WebCrypto where available (secure contexts: HTTPS / localhost),
 * falling back to the deterministic FNV hash so protocol checks still work
 * in non-secure contexts.
 */
export async function sha256Hex(input: string): Promise<string> {
  try {
    const subtle = globalThis.crypto?.subtle;
    if (subtle) {
      const bytes = new TextEncoder().encode(input);
      const digest = await subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fall through to FNV fallback
  }
  return `fnv:${hashString(input)}`;
}

export function randomSalt(byteLength = 16): string {
  try {
    const arr = new Uint8Array(byteLength);
    globalThis.crypto.getRandomValues(arr);
    return Array.from(arr)
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  } catch {
    let out = '';
    for (let i = 0; i < byteLength; i++) {
      out += Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, '0');
    }
    return out;
  }
}
