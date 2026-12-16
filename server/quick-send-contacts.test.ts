import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./ghl-service", () => ({
  getValidAccessToken: vi.fn(async () => "token"),
  findCustomValueId: vi.fn(() => "cv1"),
  fetchAllCustomValues: vi.fn(async () => [{ id: "cv1", name: "Mass SMS Message" }]),
  addTagToContact: vi.fn(async () => undefined),
  campaignResetDeps: vi.fn(() => ({})),
  ensureGhlCustomValue: vi.fn(),
}));
vi.mock("./services/campaign-reset-service", () => ({
  resetContactForCampaign: vi.fn(async () => ({ reset: false, skipped: false })),
}));

import { addTagToContact } from "./ghl-service.js";
import { appRouter } from "./routers.js";
import { readSearchTotal } from "./routers/quickSend.js";

const TOTAL = 250;
const allContacts = Array.from({ length: TOTAL }, (_, i) => ({
  id: `c${i + 1}`,
  firstName: `Pat${i + 1}`,
}));

function caller() {
  return appRouter.createCaller({
    user: null,
    req: {} as never,
    res: {} as never,
  } as never);
}

const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  if (String(url).endsWith("/contacts/search")) {
    const body = JSON.parse(String(init?.body));
    expect((init?.headers as Record<string, string>).Version).toBe("v3");
    // searchAfter (when sent) wins over page, as in GHL.
    const start = body.searchAfter
      ? Number(body.searchAfter[0])
      : (body.page - 1) * body.pageLimit;
    return new Response(
      JSON.stringify({
        contacts: allContacts
          .slice(start, start + body.pageLimit)
          .map((c, i) => ({ ...c, searchAfter: [start + i + 1, c.id] })),
        total: TOTAL,
      }),
      { status: 200 }
    );
  }
  return new Response(JSON.stringify({}), { status: 200 });
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockClear();
  vi.mocked(addTagToContact).mockClear();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Quick Send contact list", () => {
  it("reports the real total, not just the first page", async () => {
    const res = await caller().quickSend.getContacts({
      locationId: "loc1",
      page: 1,
      pageSize: 100,
    });
    expect(res.contacts).toHaveLength(100);
    expect(res.total).toBe(TOTAL);
  });

  it("returns the next page when asked", async () => {
    const res = await caller().quickSend.getContacts({
      locationId: "loc1",
      page: 3,
      pageSize: 100,
    });
    expect(res.contacts.map(c => c.id)).toEqual(
      allContacts.slice(200).map(c => c.id)
    );
  });

  it("tags every contact once when All Contacts is chosen", async () => {
    const run = caller().quickSend.saveMessage({
      locationId: "loc1",
      message: "Hello",
      contactSelection: "all",
    });
    await vi.runAllTimersAsync();
    await run;
    const tagged = vi.mocked(addTagToContact).mock.calls.map(c => c[1]);
    expect(tagged).toHaveLength(TOTAL);
    expect(new Set(tagged).size).toBe(TOTAL);
  });
});

describe("readSearchTotal", () => {
  it("reads total, totalCount or meta.total and never goes below what was loaded", () => {
    expect(readSearchTotal({ total: 500 }, 100)).toBe(500);
    expect(readSearchTotal({ totalCount: 300 }, 100)).toBe(300);
    expect(readSearchTotal({ meta: { total: 200 } }, 100)).toBe(200);
    expect(readSearchTotal({ count: 150 }, 100)).toBe(150);
    expect(readSearchTotal({}, 42)).toBe(42);
    expect(readSearchTotal({ total: 5 }, 42)).toBe(42);
  });
});
