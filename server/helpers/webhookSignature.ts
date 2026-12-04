import { createPublicKey, verify as verifySignature, type KeyObject } from "crypto";

/**
 * HighLevel's Ed25519 webhook signing keys (X-GHL-Signature), from
 * https://marketplace.gohighlevel.com/docs/webhook/WebhookIntegrationGuide
 *
 * Key rotation: from Dec 21, 2026 07:30 UTC HighLevel signs only with the new key.
 * HighLevel's guidance is to accept either key during the rotation, then drop the
 * current one. We accept the current key until GHL_KEY_CURRENT_RETIRES (two weeks
 * after the switch), then only the new key.
 */
export const GHL_KEY_NEW = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=
-----END PUBLIC KEY-----`;
export const GHL_KEY_CURRENT = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=
-----END PUBLIC KEY-----`;
export const GHL_KEY_CURRENT_RETIRES = Date.parse("2027-01-04T07:30:00Z");

/** Built-in Ed25519 keys to accept at a given time. */
export function builtInEd25519Keys(now: number = Date.now()): string[] {
  return now < GHL_KEY_CURRENT_RETIRES ? [GHL_KEY_NEW, GHL_KEY_CURRENT] : [GHL_KEY_NEW];
}

/**
 * One or more PEM public keys from a single env value. Accepts several blocks, literal
 * "\n" escapes, and a key pasted on one line (as in HighLevel's rotation email).
 */
export function parsePemKeys(raw: string): string[] {
  const text = (raw ?? "").replace(/\\n/g, "\n");
  const blocks = text.match(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g) ?? [];
  return blocks.map(block => {
    const body = block
      .replace("-----BEGIN PUBLIC KEY-----", "")
      .replace("-----END PUBLIC KEY-----", "")
      .replace(/\s+/g, "");
    return `-----BEGIN PUBLIC KEY-----\n${body}\n-----END PUBLIC KEY-----`;
  });
}

function toKeys(pems: string[]): KeyObject[] {
  const keys: KeyObject[] = [];
  for (const pem of pems) {
    try {
      keys.push(createPublicKey(pem));
    } catch (error) {
      console.error("[GHL Webhook] Ignoring unreadable public key", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return keys;
}

/**
 * Verify a HighLevel webhook over its raw body.
 * - `x-ghl-signature` (Ed25519) is checked against every Ed25519 key: the configured ones
 *   plus HighLevel's built-in current and new keys.
 * - `x-wh-signature` (legacy RSA-SHA256) is checked against configured RSA keys.
 * A request passes when any signature verifies with any matching key.
 */
export function verifyHighLevelWebhook(
  rawBody: string,
  headers: { ghlSignature?: string; whSignature?: string },
  configuredKeysPem: string,
  now: number = Date.now()
): boolean {
  const configured = toKeys(parsePemKeys(configuredKeysPem));
  const ed25519Keys = [
    ...configured.filter(k => k.asymmetricKeyType === "ed25519"),
    ...toKeys(builtInEd25519Keys(now)),
  ];
  const rsaKeys = configured.filter(k => k.asymmetricKeyType === "rsa");
  const body = Buffer.from(rawBody, "utf8");

  const check = (signature: string | undefined, keys: KeyObject[], algorithm: string | null) => {
    if (!signature || signature === "N/A") return false;
    const sig = Buffer.from(signature, "base64");
    return keys.some(key => {
      try {
        return verifySignature(algorithm, body, key, sig);
      } catch {
        return false;
      }
    });
  };

  return (
    check(headers.ghlSignature, ed25519Keys, null) ||
    check(headers.whSignature, rsaKeys, "sha256")
  );
}
