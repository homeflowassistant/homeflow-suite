import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./ghl-service", () => ({
  getLocationCustomValueMap: vi.fn(),
  saveGhlCustomValues: vi.fn(),
  describeUnsavedCustomValues: vi.fn(() => ""),
  uploadToGhlMedia: vi.fn(),
  seedDefaultGhlCustomValue: vi.fn(),
}));

import {
  getLocationCustomValueMap,
  saveGhlCustomValues,
  seedDefaultGhlCustomValue,
} from "./ghl-service.js";
import { appRouter } from "./routers.js";
import { toAbsoluteAssetUrl } from "../client/src/lib/assetUrl.js";

const mockedGetMap = vi.mocked(getLocationCustomValueMap);
const mockedSave = vi.mocked(saveGhlCustomValues);
const mockedSeed = vi.mocked(seedDefaultGhlCustomValue);
const QUOTE_LINK = "https://pawsitivelypoopfree.com/quote/{{contact.quote_slug}}";

function caller() {
  return appRouter.createCaller({
    user: null,
    req: {} as never,
    res: {} as never,
  } as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockedSave.mockResolvedValue({
    missingKeys: [],
    failedKeys: [],
    createdKeys: [],
    updatedKeys: [],
    ids: {},
  } as never);
  mockedSeed.mockResolvedValue({
    action: "filled_empty",
    id: "cq",
    name: "custom_quote_link",
    value: QUOTE_LINK,
  });
});

describe("reactivation custom quote", () => {
  it("loads gallery image 6 back so the next save keeps it", async () => {
    mockedGetMap.mockResolvedValue(
      new Map([
        ["image_5", { id: "5", value: "https://cdn.example.com/five.jpg" }],
        ["image_6", { id: "6", value: "https://cdn.example.com/six.jpg" }],
      ]) as never
    );
    const settings = await caller().reactivation.getSettings({ locationId: "loc1" });
    expect(settings.customQuote.image5).toBe("https://cdn.example.com/five.jpg");
    expect(settings.customQuote.image6).toBe("https://cdn.example.com/six.jpg");
  });

  it("saves gallery image 6 to the image_6 custom value", async () => {
    await caller().reactivation.saveCustomValuesSettings({
      locationId: "loc1",
      reactivationOption: "Custom Quote & Link",
      onetimeTiming: "Never",
      customQuoteData: {
        businessLogo: "https://cdn.example.com/logo.png",
        image6: "https://homeflow-suite.vercel.app/dog-photo.webp",
        sendQuoteAutomatically: true,
        showCardSection: true,
      },
    });
    const updates = mockedSave.mock.calls[0][1] as Record<string, string>;
    expect(updates.image_6).toBe("https://homeflow-suite.vercel.app/dog-photo.webp");
    expect(updates.reactivation_options).toBe("Custom-Link");
  });
});

describe("custom_quote_link", () => {
  it("fills the link when Reactivation is saved with Custom Quote & Link", async () => {
    await caller().reactivation.saveCustomValuesSettings({
      locationId: "loc1",
      reactivationOption: "Custom Quote & Link",
      onetimeTiming: "Never",
    });
    expect(mockedSeed).toHaveBeenCalledWith("loc1", "custom_quote_link", QUOTE_LINK);
  });

  it("does not touch the link when Reactivation is saved as Lite", async () => {
    await caller().reactivation.saveCustomValuesSettings({
      locationId: "loc1",
      reactivationOption: "Lite",
      onetimeTiming: "Never",
    });
    expect(mockedSeed).not.toHaveBeenCalled();
  });

  it("fills the link when the Follow-Up option is set to Custom Quote & Link", async () => {
    await caller().requestScheduling.saveLeadFollowUpOption({
      locationId: "loc1",
      leadFollowUpOption: "Custom Quote & Link",
    });
    expect(mockedSeed).toHaveBeenCalledWith("loc1", "custom_quote_link", QUOTE_LINK);
  });

  it("fills the link when Follow-Up settings are saved with Custom Quote & Link", async () => {
    await caller().requestScheduling.saveCustomValuesSettings({
      locationId: "loc1",
      leadFollowUpOption: "Custom Quote & Link",
      initialRequestScheduling: "Immediately",
      followUpLimit: "3",
    });
    expect(mockedSeed).toHaveBeenCalledWith("loc1", "custom_quote_link", QUOTE_LINK);
  });

  it("reports an error when GHL does not store the link", async () => {
    mockedSeed.mockResolvedValue({
      action: "failed",
      id: "failed",
      name: "custom_quote_link",
      value: QUOTE_LINK,
    });
    await expect(
      caller().reactivation.saveCustomValuesSettings({
        locationId: "loc1",
        reactivationOption: "Custom Quote & Link",
        onetimeTiming: "Never",
      })
    ).rejects.toThrow(/Custom Quote Link/);
  });
});

describe("toAbsoluteAssetUrl", () => {
  const origin = "https://homeflow-suite.vercel.app";

  it("turns a placeholder path into a full URL on the app's origin", () => {
    expect(toAbsoluteAssetUrl("/dog-photo.webp", origin)).toBe(
      "https://homeflow-suite.vercel.app/dog-photo.webp"
    );
  });

  it("leaves hosted URLs, uploads and empty values alone", () => {
    expect(toAbsoluteAssetUrl("https://cdn.example.com/a.png", origin)).toBe(
      "https://cdn.example.com/a.png"
    );
    expect(toAbsoluteAssetUrl("data:image/png;base64,AAAA", origin)).toBe(
      "data:image/png;base64,AAAA"
    );
    expect(toAbsoluteAssetUrl("//cdn.example.com/a.png", origin)).toBe(
      "//cdn.example.com/a.png"
    );
    expect(toAbsoluteAssetUrl("", origin)).toBeUndefined();
    expect(toAbsoluteAssetUrl(null, origin)).toBeUndefined();
  });
});
