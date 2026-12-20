import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGO = "aes-256-gcm";

function keyBytes(keyB64?: string): Buffer {
  const raw = keyB64 ?? process.env.CONNECTIONS_KEY ?? "";
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error("CONNECTIONS_KEY fehlt oder ist ungültig (32 Bytes, base64).");
  }
  return key;
}

/** AES-256-GCM. Format: base64url(iv).base64url(tag).base64url(ciphertext). */
export function encryptSecret(plain: string, keyB64?: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, keyBytes(keyB64), iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ct].map((b) => b.toString("base64url")).join(".");
}

export function decryptSecret(enc: string, keyB64?: string): string {
  const [ivB64, tagB64, ctB64] = enc.split(".");
  if (!ivB64 || !tagB64 || !ctB64) throw new Error("Verschlüsselter Wert ist beschädigt.");
  const decipher = createDecipheriv(ALGO, keyBytes(keyB64), Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ctB64, "base64url")), decipher.final()]).toString("utf8");
}
