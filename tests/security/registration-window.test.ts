import { describe, expect, it } from "vitest";
import { getRegistrationWindow } from "@/lib/registration-window";

const CLOSES = new Date("2027-01-01T00:00:00+05:30");
const OPENS = new Date("2027-01-01T00:00:00+05:30");

describe("registration windows", () => {
  it("allows online registration before the configured deadline", () => {
    expect(
      getRegistrationWindow("online", new Date("2026-12-31T23:59:59+05:30"), {
        closesAt: CLOSES,
        onspotOpensAt: OPENS,
      })
    ).toEqual({ open: true });
  });

  it("closes online registration at and after the deadline", () => {
    for (const now of [
      new Date("2027-01-01T00:00:00+05:30"),
      new Date("2027-01-02T10:00:00+05:30"),
    ]) {
      expect(
        getRegistrationWindow("online", now, { closesAt: CLOSES, onspotOpensAt: OPENS })
      ).toMatchObject({ open: false });
    }
  });

  it("keeps on-spot registration closed until its opening time", () => {
    expect(
      getRegistrationWindow("onspot", new Date("2026-12-31T23:59:59+05:30"), {
        closesAt: CLOSES,
        onspotOpensAt: OPENS,
      })
    ).toMatchObject({ open: false });
  });

  it("opens on-spot registration at its opening time", () => {
    expect(
      getRegistrationWindow("onspot", new Date("2027-01-01T00:00:00+05:30"), {
        closesAt: CLOSES,
        onspotOpensAt: OPENS,
      })
    ).toEqual({ open: true });
  });
});
