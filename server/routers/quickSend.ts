/**
 * Quick Send tRPC Router
 *
 * Provides:
 * - getContacts: Search/list contacts for the contact selection modal
 * - saveMessage: Save message to GHL custom value + tag selected contacts
 */

import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { locationProcedure, router } from "../_core/trpc.js";
import {
  getValidAccessToken,
  findCustomValueId,
  fetchAllCustomValues,
  addTagToContact,
  campaignResetDeps,
  ensureGhlCustomValue,
} from "../ghl-service.js";
import { resetContactForCampaign } from "../services/campaign-reset-service.js";

const GHL_BASE_URL = "https://services.leadconnectorhq.com";
const GHL_API_VERSION = "2021-07-28";
const QUICK_SEND_TAG = "quick-send";

// ─── GHL Headers Helper ──────────────────────────────────────────────
function ghlHeaders(
  accessToken: string,
  contentType = "application/json",
  apiVersion: string = GHL_API_VERSION
) {
  return {
    Authorization: `Bearer ${accessToken}`,
    Version: apiVersion,
    "Content-Type": contentType,
    Accept: "application/json",
  };
}

// ─── Quick Send Router ───────────────────────────────────────────────
export const quickSendRouter = router({
  /**
   * Search and list contacts for the contact selection modal.
   * Uses GHL contacts/search endpoint with pagination.
   */
  getContacts: locationProcedure
    .input(
      z.object({
        locationId: z.string().min(1),
        search: z.string().optional().default(""),
        page: z.number().int().min(1).optional().default(1),
        pageSize: z.number().int().min(1).max(100).optional().default(50),
      })
    )
    .query(async ({ input }) => {
      const locationId = input.locationId.trim();
      const accessToken = await getValidAccessToken(locationId);

      // If search query, use the search endpoint
      if (input.search.trim()) {
        return searchContacts(
          locationId,
          accessToken,
          input.search.trim(),
          input.page,
          input.pageSize
        );
      }

      // Otherwise, list contacts with pagination
      return listContacts(locationId, accessToken, input.page, input.pageSize);
    }),

  /**
   * Save the Quick Send message to GHL custom value and tag selected contacts.
   * 1. Updates the "Mass SMS Message" custom value (existing only, never creates new)
   * 2. Tags all selected contacts with "quick-send"
   */
  saveMessage: locationProcedure
    .input(
      z.object({
        locationId: z.string().min(1, "Location ID is required"),
        message: z.string().min(1, "Message is required"),
        contactSelection: z.enum(["all", "selected"]),
        contactIds: z.array(z.string().min(1)).optional().default([]),
      })
    )
    .mutation(async ({ input }) => {
      const locationId = input.locationId.trim();

      // Validate
      if (!locationId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Location ID cannot be empty",
        });
      }
      if (!input.message.trim()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Message cannot be empty",
        });
      }

      const accessToken = await getValidAccessToken(locationId);

      // ── Step 1: Save message to GHL custom value ──
      const messageSaved = await saveMessageToCustomValue(
        locationId,
        accessToken,
        input.message.trim()
      );

      // ── Step 2: Tag selected contacts ──
      let tagResults = { total: 0, tagged: 0, failed: 0 };

      if (input.contactSelection === "all") {
        // Get all contact IDs and tag them
        tagResults = await tagAllContacts(locationId, accessToken);
      } else if (
        input.contactSelection === "selected" &&
        input.contactIds.length > 0
      ) {
        tagResults = await tagContactsByIds(
          locationId,
          accessToken,
          input.contactIds
        );
      }

      return {
        success: true,
        messageSaved,
        contactsTagged: tagResults,
      };
    }),
});

// ─── Helper: List / search contacts ──────────────────────────────────
// Uses GHL's POST /contacts/search, which pages by page number and returns
// the real total. (The old GET /contacts/ endpoint ignores `page`, pages by
// startAfterId and reports the total in meta.total, so the modal showed at
// most 100 contacts and "All Contacts" kept re-reading the first page.)
type ContactPage = {
  contacts: any[];
  total: number;
  page: number;
  pageSize: number;
  /** Cursor for the next page (GHL's searchAfter of the last contact). */
  nextSearchAfter?: unknown[];
};

function mapContact(c: any) {
  return {
    id: c.id,
    firstName: c.firstName || "",
    lastName: c.lastName || "",
    name: c.name || c.contactName || "",
    email: c.email || "",
    phone: c.phone || "",
  };
}

export function readSearchTotal(data: any, fallback: number): number {
  const total = Number(
    data?.total ?? data?.totalCount ?? data?.count ?? data?.meta?.total
  );
  return Number.isFinite(total) && total >= fallback ? total : fallback;
}

async function searchContactsPage(
  locationId: string,
  accessToken: string,
  page: number,
  pageSize: number,
  query?: string,
  searchAfter?: unknown[]
): Promise<ContactPage> {
  // Search Contacts (v3): `page` works up to page x pageLimit = 10,000;
  // `searchAfter` (when sent, page is ignored) reads past that.
  const resp = await fetch(`${GHL_BASE_URL}/contacts/search`, {
    method: "POST",
    headers: ghlHeaders(accessToken, undefined, "v3"),
    body: JSON.stringify({
      locationId,
      pageLimit: pageSize,
      ...(searchAfter ? { searchAfter } : { page }),
      ...(query ? { query: query.slice(0, 75) } : {}),
      sort: [{ field: "dateAdded", direction: "desc" }],
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Failed to ${query ? "search" : "fetch"} contacts: ${resp.status} ${body}`,
    });
  }

  const data = (await resp.json()) as any;
  const contacts = (data.contacts || []).map(mapContact);
  const loadedSoFar = (page - 1) * pageSize + contacts.length;
  const last = (data.contacts || [])[(data.contacts || []).length - 1];
  return {
    contacts,
    total: readSearchTotal(data, loadedSoFar),
    page,
    pageSize,
    nextSearchAfter: Array.isArray(last?.searchAfter) ? last.searchAfter : undefined,
  };
}

function listContacts(
  locationId: string,
  accessToken: string,
  page: number,
  pageSize: number
): Promise<ContactPage> {
  return searchContactsPage(locationId, accessToken, page, pageSize);
}

function searchContacts(
  locationId: string,
  accessToken: string,
  query: string,
  page: number,
  pageSize: number
): Promise<ContactPage> {
  return searchContactsPage(locationId, accessToken, page, pageSize, query);
}

// ─── Helper: Save message to GHL custom value ────────────────────────
async function saveMessageToCustomValue(
  locationId: string,
  accessToken: string,
  message: string
): Promise<boolean> {
  // Fetch all custom values
  let customValues: any[];
  try {
    customValues = await fetchAllCustomValues(locationId, accessToken);
  } catch (err) {
    console.error("[QuickSend] Failed to fetch custom values:", err);
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message:
        "Failed to fetch GHL custom values. Please check your connection.",
    });
  }

  // Find the "Mass SMS Message" custom value
  const customValueId = findCustomValueId(customValues, "Mass SMS Message");

  if (!customValueId) {
    // Also try alternate matching
    const alternate = customValues.find(cv => {
      const name = String(cv.name || cv.key || cv.fieldKey || "").toLowerCase();
      return (
        name.includes("mass") &&
        name.includes("sms") &&
        name.includes("message")
      );
    });
    const altId = (alternate?.id || alternate?._id) as string | undefined;
    if (altId) {
      return doPutCustomValue(
        locationId,
        accessToken,
        altId,
        String(alternate?.name || "Mass SMS Message"),
        message
      );
    }
    // The sub-account does not have the value yet: create it so the message
    // is saved instead of failing.
    const created = await ensureGhlCustomValue(
      locationId,
      "Mass SMS Message",
      message
    );
    if (created.id === "create_failed") {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message:
          'Custom value "Mass SMS Message" could not be created in your GHL account. Please try again.',
      });
    }
    return true;
  }

  // Get the display name to preserve it
  const existingCv = customValues.find(
    cv => (cv.id || cv._id) === customValueId
  );
  const displayName = String(existingCv?.name || "Mass SMS Message");

  return doPutCustomValue(
    locationId,
    accessToken,
    customValueId,
    displayName,
    message
  );
}

async function doPutCustomValue(
  locationId: string,
  accessToken: string,
  customValueId: string,
  displayName: string,
  value: string
): Promise<boolean> {
  const url = `${GHL_BASE_URL}/locations/${encodeURIComponent(locationId)}/customValues/${encodeURIComponent(customValueId)}`;

  const resp = await fetch(url, {
    method: "PUT",
    headers: ghlHeaders(accessToken),
    body: JSON.stringify({ name: displayName, value }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    console.error(
      `[QuickSend] Failed to update custom value: ${resp.status} ${body}`
    );
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Failed to save message to GHL. Error: ${resp.status}`,
    });
  }

  return true;
}

// ─── Helper: Tag all contacts ────────────────────────────────────────
async function tagAllContacts(
  locationId: string,
  accessToken: string
): Promise<{ total: number; tagged: number; failed: number }> {
  const ids = new Set<string>();
  const pageSize = 100;

  let cursor: unknown[] | undefined;
  for (let page = 1; ; page++) {
    let result: ContactPage;
    try {
      result = await searchContactsPage(
        locationId,
        accessToken,
        page,
        pageSize,
        undefined,
        cursor
      );
    } catch (err) {
      console.error(`[QuickSend] Failed to fetch contacts page ${page}:`, err);
      break;
    }
    const before = ids.size;
    for (const c of result.contacts) if (c.id) ids.add(c.id);
    // Stop on a short page, when the total is reached, or if a page adds
    // nothing new (guards against an endless loop).
    if (
      result.contacts.length < pageSize ||
      ids.size >= result.total ||
      ids.size === before
    ) {
      break;
    }
    cursor = result.nextSearchAfter;
  }

  return tagContactsByIds(locationId, accessToken, Array.from(ids));
}

// ─── Helper: Tag contacts by IDs ─────────────────────────────────────
async function tagContactsByIds(
  locationId: string,
  accessToken: string,
  contactIds: string[]
): Promise<{ total: number; tagged: number; failed: number }> {
  let tagged = 0;
  let failed = 0;

  for (let i = 0; i < contactIds.length; i++) {
    try {
      // A contact still waiting in the Mass SMS queue is taken out first, so
      // re-sending restarts it instead of sending the message twice.
      await resetContactForCampaign(
        locationId,
        contactIds[i],
        QUICK_SEND_TAG,
        campaignResetDeps()
      );
      await addTagToContact(locationId, contactIds[i], QUICK_SEND_TAG);
      tagged++;
    } catch (err) {
      console.warn(`[QuickSend] Failed to tag contact ${contactIds[i]}:`, err);
      failed++;
    }

    // Rate limiting: wait 200ms between tag requests
    if (i < contactIds.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
  }

  return {
    total: contactIds.length,
    tagged,
    failed,
  };
}
