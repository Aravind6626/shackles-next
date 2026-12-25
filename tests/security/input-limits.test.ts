import { describe, expect, it } from "vitest";
import {
  MAX_CSV_DATA_ROWS,
  MAX_CSV_FIELD_LENGTH,
  parseCsv,
  stringifyCsvRow,
  validateCsvLimits,
} from "@/lib/csv";
import { exceedsContentLength, payloadTooLargeResponse } from "@/lib/request-guards";
import { authConfig } from "@/auth.config";

type Authorized = NonNullable<NonNullable<typeof authConfig.callbacks>["authorized"]>;

function authorize(
  pathname: string,
  user?: { role: string }
): boolean | Response {
  const authorized = authConfig.callbacks?.authorized as Authorized;
  const request = { nextUrl: new URL(`https://example.test${pathname}`) };
  return authorized({
    auth: user ? ({ user } as never) : null,
    request: request as never,
  }) as boolean | Response;
}

describe("CSV input limits", () => {
  it("parses quoted fields and trims values", () => {
    expect(parseCsv('name,note\r\n"Ada, Lovelace","line ""one"""\r\n')).toEqual([
      ["name", "note"],
      ["Ada, Lovelace", 'line "one"'],
    ]);
  });

  it("rejects CSVs with more than the maximum number of data rows", () => {
    const rows = [["name"], ...Array.from({ length: MAX_CSV_DATA_ROWS + 1 }, (_, i) => [`row-${i}`])];
    expect(validateCsvLimits(rows)).toContain("too many rows");
  });

  it("accepts the maximum number of data rows and rejects oversized fields", () => {
    const rows = [["name"], ...Array.from({ length: MAX_CSV_DATA_ROWS }, (_, i) => [`row-${i}`])];
    expect(validateCsvLimits(rows)).toBeNull();

    const oversized = [["name"], ["a".repeat(MAX_CSV_FIELD_LENGTH + 1)]];
    expect(validateCsvLimits(oversized)).toContain("longer than");
  });

  it("escapes spreadsheet formulas, including those preceded by whitespace", () => {
    expect(stringifyCsvRow(["=cmd", " +SUM(A1)", "safe", "  -1"])).toBe(
      "'=cmd,' +SUM(A1),safe,'  -1"
    );
  });
});

describe("request size guards", () => {
  it("rejects oversized Content-Length headers", () => {
    const request = new Request("https://example.test/upload", {
      headers: { "content-length": "2048" },
    });
    expect(exceedsContentLength(request, 1024)).toBe(true);
    expect(exceedsContentLength(new Request("https://example.test/upload"), 1024)).toBe(false);
  });

  it("returns a 413 JSON response", async () => {
    const response = payloadTooLargeResponse("Too big");
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toEqual({ error: "Too big" });
  });
});

describe("auth.config authorized route predicate", () => {
  it("requires authentication for protected pages and APIs", () => {
    expect(authorize("/userDashboard")).toBe(false);
    expect(authorize("/accommodation/payment")).toBe(false);
    expect(authorize("/api/some-protected-route")).toBe(false);
  });

  it("allows logged-in users on protected pages", () => {
    expect(authorize("/userDashboard", { role: "PARTICIPANT" })).toBe(true);
    expect(authorize("/accommodation", { role: "PARTICIPANT" })).toBe(true);
  });

  it("enforces staff-role restrictions on admin pages", () => {
    expect(authorize("/admin/marking", { role: "VOLUNTEER" })).toBe(false);
    expect(authorize("/admin/marking", { role: "COORDINATOR" })).toBe(true);
    expect(authorize("/admin/scanner", { role: "VOLUNTEER" })).toBe(true);
    expect(authorize("/admin/staff-management", { role: "COORDINATOR" })).toBe(false);
    expect(authorize("/admin/staff-management", { role: "ADMIN" })).toBe(true);
  });

  it("enforces admin-only API routes except coordinator exports", () => {
    expect(authorize("/api/admin/csv/registrations/export", { role: "COORDINATOR" })).toBe(false);
    expect(authorize("/api/admin/csv/attendance/export", { role: "COORDINATOR" })).toBe(true);
    expect(authorize("/api/admin/download-abstracts/evt-1", { role: "COORDINATOR" })).toBe(true);
    expect(authorize("/api/admin/csv/events/import", { role: "ADMIN" })).toBe(true);
  });
});
