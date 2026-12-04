import { generateKeyPairSync, sign } from "crypto";
import { describe, expect, it } from "vitest";
import {
  builtInEd25519Keys,
  GHL_KEY_CURRENT,
  GHL_KEY_CURRENT_RETIRES,
  GHL_KEY_NEW,
  parsePemKeys,
  verifyHighLevelWebhook,
} from "./helpers/webhookSignature";

const body = JSON.stringify({ type: "INSTALL", locationId: "loc_123", companyId: "co_1" });
const pem = (k: ReturnType<typeof generateKeyPairSync>["publicKey"]) =>
  k.export({ type: "spki", format: "pem" }).toString();

describe("HighLevel webhook signature key rotation", () => {
  it("accepts an Ed25519 signature from a configured key", () => {
    const a = generateKeyPairSync("ed25519");
    const sig = sign(null, Buffer.from(body), a.privateKey).toString("base64");
    expect(verifyHighLevelWebhook(body, { ghlSignature: sig }, pem(a.publicKey))).toBe(true);
    expect(verifyHighLevelWebhook(body + " ", { ghlSignature: sig }, pem(a.publicKey))).toBe(false);
  });

  it("accepts a signature from either of two configured keys", () => {
    const a = generateKeyPairSync("ed25519");
    const b = generateKeyPairSync("ed25519");
    const sigB = sign(null, Buffer.from(body), b.privateKey).toString("base64");
    expect(
      verifyHighLevelWebhook(body, { ghlSignature: sigB }, `${pem(a.publicKey)}\n${pem(b.publicKey)}`)
    ).toBe(true);
    expect(verifyHighLevelWebhook(body, { ghlSignature: sigB }, pem(a.publicKey))).toBe(false);
  });

  it("still verifies legacy RSA x-wh-signature with a configured RSA key", () => {
    const r = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const sig = sign("sha256", Buffer.from(body), r.privateKey).toString("base64");
    expect(verifyHighLevelWebhook(body, { whSignature: sig }, pem(r.publicKey))).toBe(true);
    expect(verifyHighLevelWebhook(body, { whSignature: "bm9wZQ==" }, pem(r.publicKey))).toBe(false);
  });

  it("checks x-ghl-signature with the built-in Ed25519 keys even when only an RSA key is configured", () => {
    const r = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const stranger = generateKeyPairSync("ed25519");
    const sig = sign(null, Buffer.from(body), stranger.privateKey).toString("base64");
    // Not HighLevel's key, so it must fail, but it must not throw on the key type mismatch.
    expect(verifyHighLevelWebhook(body, { ghlSignature: sig }, pem(r.publicKey))).toBe(false);
  });

  it("rejects missing or placeholder signatures", () => {
    expect(verifyHighLevelWebhook(body, {}, GHL_KEY_NEW)).toBe(false);
    expect(verifyHighLevelWebhook(body, { ghlSignature: "N/A" }, GHL_KEY_NEW)).toBe(false);
  });

  it("accepts the current key until it retires, then only the new key", () => {
    expect(builtInEd25519Keys(Date.parse("2026-12-10T00:00:00Z"))).toEqual([GHL_KEY_NEW, GHL_KEY_CURRENT]);
    expect(builtInEd25519Keys(Date.parse("2026-12-22T00:00:00Z"))).toEqual([GHL_KEY_NEW, GHL_KEY_CURRENT]);
    expect(builtInEd25519Keys(GHL_KEY_CURRENT_RETIRES)).toEqual([GHL_KEY_NEW]);
  });

  it("parses keys pasted on one line, with \\n escapes, or as several blocks", () => {
    const oneLine =
      "-----BEGIN PUBLIC KEY----- MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY= -----END PUBLIC KEY-----";
    expect(parsePemKeys(oneLine)).toEqual([GHL_KEY_NEW]);
    expect(parsePemKeys(GHL_KEY_CURRENT.replace(/\n/g, "\\n"))).toEqual([GHL_KEY_CURRENT]);
    expect(parsePemKeys(`${GHL_KEY_NEW}\n${GHL_KEY_CURRENT}`)).toHaveLength(2);
    expect(parsePemKeys("")).toEqual([]);
  });
});
