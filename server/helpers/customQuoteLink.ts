import { TRPCError } from "@trpc/server";
import { ENV } from "../_core/env.js";
import { seedDefaultGhlCustomValue } from "../ghl-service.js";

/**
 * The Custom Quote trigger links redirect to {{custom_values.custom_quote_link}}.
 * n8n publishes every sub-account's quote page on the shared quote site and
 * stores the page slug on the contact (`quote_slug`), so the link is the same
 * template for every sub-account. If it is empty, the trigger link redirects
 * to a blank page.
 */
export const CUSTOM_QUOTE_LINK_KEY = "custom_quote_link";

export function customQuoteLinkValue(): string {
  const base = ENV.quotePageBaseUrl.trim().replace(/\/+$/, "");
  return `${base}/{{contact.quote_slug}}`;
}

/**
 * Create or fill `custom_quote_link` when it is missing or empty. A value the
 * client already set is never overwritten.
 */
export async function ensureCustomQuoteLink(locationId: string): Promise<void> {
  const result = await seedDefaultGhlCustomValue(
    locationId,
    CUSTOM_QUOTE_LINK_KEY,
    customQuoteLinkValue()
  );
  if (result.action === "failed") {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Your settings were saved, but the Custom Quote Link could not be set in GHL. Please save again.",
    });
  }
}
