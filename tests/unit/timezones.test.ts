import { afterEach, describe, expect, it, vi } from "vitest";
import { deviceTimezoneAction, listTimeZones } from "@scholar/domain";

describe("listTimeZones (deterministic server-rendered option list)", () => {
  afterEach(() => vi.restoreAllMocks());

  it("always starts with UTC, even when the runtime omits it (Node 22)", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["Europe/Paris", "Africa/Abidjan"]);
    expect(listTimeZones()).toEqual(["UTC", "Africa/Abidjan", "Europe/Paris"]);
  });

  it("gives the same list whether or not the runtime lists UTC (Safari vs Node)", () => {
    const zones = ["Africa/Abidjan", "America/New_York"];
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValueOnce(zones);
    const node = listTimeZones();
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValueOnce(["UTC", ...zones]);
    expect(listTimeZones()).toEqual(node);
  });

  it("adds a valid saved zone the runtime does not list, and drops invalid extras", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockReturnValue(["Europe/Paris"]);
    expect(listTimeZones(["America/New_York", "Mars/Olympus_Mons", "Europe/Paris"])).toEqual([
      "UTC",
      "America/New_York",
      "Europe/Paris",
    ]);
  });

  it("still offers UTC when Intl.supportedValuesOf is unavailable", () => {
    vi.spyOn(Intl, "supportedValuesOf").mockImplementation(() => {
      throw new TypeError("not supported");
    });
    expect(listTimeZones(["Asia/Tokyo"])).toEqual(["UTC", "Asia/Tokyo"]);
  });

  it("includes the real runtime zones with no duplicates", () => {
    const list = listTimeZones(["UTC"]);
    expect(list[0]).toBe("UTC");
    expect(list).toContain("America/New_York");
    expect(new Set(list).size).toBe(list.length);
  });
});

describe("deviceTimezoneAction (default to the browser zone)", () => {
  it("does nothing before the browser zone is known (server render)", () => {
    expect(deviceTimezoneAction(null, null, null)).toEqual({ kind: "none" });
  });

  it("saves the device zone when the student has none yet", () => {
    expect(deviceTimezoneAction(null, "America/New_York", null)).toEqual({
      kind: "save",
      zone: "America/New_York",
    });
  });

  it("offers, never forces, a switch when a saved zone differs from the device", () => {
    expect(deviceTimezoneAction("UTC", "America/New_York", null)).toEqual({
      kind: "offer",
      zone: "America/New_York",
    });
  });

  it("stays quiet when zones match or the student kept this exact pair", () => {
    expect(deviceTimezoneAction("America/New_York", "America/New_York", null).kind).toBe("none");
    expect(deviceTimezoneAction("UTC", "America/New_York", "UTC|America/New_York").kind).toBe(
      "none",
    );
    // A different device zone later (travel) asks again.
    expect(deviceTimezoneAction("UTC", "Europe/London", "UTC|America/New_York").kind).toBe("offer");
  });
});
