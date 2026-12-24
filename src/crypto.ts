import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export const token = (bytes = 32) => randomBytes(bytes).toString("base64url");

/** AES-256-GCM with the purpose bound as associated data, so a value sealed for one use cannot be opened as another. */
export function seal(key: Buffer, purpose: string, value: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(purpose));
  const body = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

export function open(key: Buffer, purpose: string, sealed: string): string | null {
  try {
    const raw = Buffer.from(sealed, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12)).setAAD(Buffer.from(purpose));
    decipher.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** The secret an application verifies lifecycle requests with. Derived, so there is nothing to store or leak from the database. */
export const lifecycleSecret = (key: Buffer, application: string, generation: number) =>
  `whsec_${createHmac("sha256", key).update(`${application}:${generation}`).digest("base64")}`;

/** Standard Webhooks (https://www.standardwebhooks.com) signature: `v1,` + base64(HMAC-SHA256(secret, id.timestamp.body)). */
export const sign = (secret: string, id: string, timestamp: number, body: string) =>
  `v1,${createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${timestamp}.${body}`).digest("base64")}`;

/** What an application does with a request it receives (also used by the tests' reference application). */
export function verify(secret: string, headers: Record<string, string | string[] | undefined>, body: string, now = Date.now()): boolean {
  const [id, timestamp, signature] = ["webhook-id", "webhook-timestamp", "webhook-signature"].map((name) => String(headers[name] ?? ""));
  if (!id || !signature || Math.abs(now / 1000 - Number(timestamp)) > 300 || !Number(timestamp)) return false;
  const expected = Buffer.from(sign(secret, id, Number(timestamp), body));
  return signature.split(" ").some((candidate) => candidate.length === expected.length && timingSafeEqual(Buffer.from(candidate), expected));
}
