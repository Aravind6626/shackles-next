import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  eventFindManyMock,
  eventCreateMock,
  eventUpdateMock,
  userFindUniqueMock,
  transactionMock,
  revalidatePathMock,
  revalidateTagMock,
  logAdminAuditMock,
  rateLimitMock,
} = vi.hoisted(() => ({
  eventFindManyMock: vi.fn(),
  eventCreateMock: vi.fn(),
  eventUpdateMock: vi.fn(),
  userFindUniqueMock: vi.fn(),
  transactionMock: vi.fn(),
  revalidatePathMock: vi.fn(),
  revalidateTagMock: vi.fn(),
  logAdminAuditMock: vi.fn(),
  rateLimitMock: vi.fn(async () => ({ success: true, remaining: 49, reset: Date.now() + 60_000 })),
}));

vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: any[]) => any) => fn,
  revalidatePath: revalidatePathMock,
  revalidateTag: revalidateTagMock,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: userFindUniqueMock },
    event: {
      findMany: eventFindManyMock,
      create: eventCreateMock,
      update: eventUpdateMock,
    },
    $transaction: transactionMock,
  },
}));

vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({ userId: "admin-1" })),
}));

vi.mock("@/lib/admin-audit", () => ({
  logAdminAudit: logAdminAuditMock,
}));

vi.mock("@/lib/rate-limit", () => ({
  createRateLimiter: () => ({ limit: rateLimitMock }),
}));

import {
  getCachedPublicEventsByType,
  getCachedPublicWorkshops,
  revalidatePublicEvents,
} from "@/lib/cached-queries";
import { POST as importEventsCsv } from "@/app/api/admin/csv/events/import/route";
import { GET as getTemplateCsv } from "@/app/api/admin/csv/events/template/route";
import { GET as exportEventsCsv } from "@/app/api/admin/csv/events/export/route";
import { cloneTemplateEventsToYear } from "@/server/services/year-bootstrap.service";

describe("public event/workshop queries, CSV import/export, and bootstrap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    userFindUniqueMock.mockResolvedValue({ id: "admin-1", email: "admin@shackles.com", role: "ADMIN" });
    eventFindManyMock.mockResolvedValue([]);
    eventCreateMock.mockResolvedValue({ id: "evt-1" });
    eventUpdateMock.mockResolvedValue({ id: "evt-1" });
  });

  it("queries public events including legacy category=null and serializes dates", async () => {
    const start = new Date("2026-03-25T09:30:00.000Z");
    const end = new Date("2026-03-25T11:00:00.000Z");

    eventFindManyMock.mockResolvedValueOnce([
      {
        id: "e1",
        name: "VISION TRIAL",
        description: null,
        rulesUrl: null,
        date: start,
        endDate: end,
        participationMode: "TEAM",
        teamMinSize: 2,
        teamMaxSize: 3,
        trainerName: null,
        coordinatorName: "HARISH J",
        coordinatorPhone: "7305432775",
        contactName: null,
        contactPhone: null,
      },
    ]);

    const result = await getCachedPublicEventsByType(2026, "TECHNICAL");

    expect(eventFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          year: 2026,
          type: "TECHNICAL",
          OR: [{ category: "EVENT" }, { category: null }],
          isActive: true,
          isTemplate: false,
          isArchived: false,
        },
      })
    );
    expect(result[0].date).toBe(start.toISOString());
    expect(result[0].endDate).toBe(end.toISOString());
  });

  it("queries public workshops with isTemplate=false and category/type fallback", async () => {
    await getCachedPublicWorkshops(2026);

    expect(eventFindManyMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          year: 2026,
          OR: [{ category: "WORKSHOP" }, { category: null, type: "WORKSHOP" }],
          isActive: true,
          isTemplate: false,
          isArchived: false,
        },
      })
    );
  });

  it("revalidates events tag immediately along with public paths", () => {
    revalidatePublicEvents();

    expect(revalidateTagMock).toHaveBeenCalledWith("events", { expire: 0 });
    expect(revalidatePathMock).toHaveBeenCalledWith("/events/technical");
    expect(revalidatePathMock).toHaveBeenCalledWith("/events/non-technical");
    expect(revalidatePathMock).toHaveBeenCalledWith("/events/special");
    expect(revalidatePathMock).toHaveBeenCalledWith("/workshops");
  });

  it("sets default EVENT/WORKSHOP category on CSV import and rejects invalid category", async () => {
    const csv = [
      "name,type,category,participationMode,isActive",
      "VISION TRIAL,TECHNICAL,,TEAM,true",
      "AI WORKSHOP,WORKSHOP,,INDIVIDUAL,true",
      "EV TECH WORKSHOP,TECHNICAL,WORKSHOP,INDIVIDUAL,true",
    ].join("\n");

    const file = new File([csv], "events.csv", { type: "text/csv" });
    const formData = new FormData();
    formData.append("file", file);

    const response = await importEventsCsv(
      new Request("http://localhost/api/admin/csv/events/import", {
        method: "POST",
        body: formData,
      })
    );
    const body = await response.json();

    expect(body.imported).toBe(3);
    expect(eventCreateMock).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        data: expect.objectContaining({ name: "VISION TRIAL", category: "EVENT" }),
      })
    );
    expect(eventCreateMock).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        data: expect.objectContaining({ name: "AI WORKSHOP", category: "WORKSHOP" }),
      })
    );
    expect(eventCreateMock).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        data: expect.objectContaining({ name: "EV TECH WORKSHOP", type: "TECHNICAL", category: "WORKSHOP" }),
      })
    );
    expect(revalidateTagMock).toHaveBeenCalledWith("events", { expire: 0 });

    const badCsv = "name,type,category\nBAD ROW,TECHNICAL,INVALID_CAT\n";
    const badForm = new FormData();
    badForm.append("file", new File([badCsv], "bad.csv", { type: "text/csv" }));
    const badRes = await importEventsCsv(
      new Request("http://localhost/api/admin/csv/events/import", {
        method: "POST",
        body: badForm,
      })
    );
    const badBody = await badRes.json();
    expect(badBody.skipped).toBe(1);
    expect(badBody.errors[0]).toContain("category must be EVENT or WORKSHOP.");
  });

  it("includes category column in CSV template and CSV export", async () => {
    const templateRes = await getTemplateCsv();
    const templateText = await templateRes.text();
    const templateHeader = templateText.split("\n")[0];
    expect(templateHeader).toContain(",category,");

    eventFindManyMock.mockResolvedValueOnce([
      {
        name: "EV Workshop",
        year: 2026,
        type: "WORKSHOP",
        category: null,
        dayLabel: "DAY1",
        date: null,
        endDate: null,
        description: null,
        rulesUrl: null,
        coordinatorName: null,
        coordinatorPhone: null,
        trainerName: "Dr. Volt",
        contactName: null,
        contactPhone: null,
        participationMode: "INDIVIDUAL",
        teamMinSize: null,
        teamMaxSize: null,
        maxTeams: null,
        maxParticipants: 50,
        isAllDay: false,
        isActive: true,
      },
    ]);

    const exportRes = await exportEventsCsv();
    const exportText = await exportRes.text();
    expect(exportText.split("\n")[0]).toContain(",category,");
    expect(exportText.split("\n")[1]).toContain(",WORKSHOP,");
  });

  it("preserves template category during year bootstrap", async () => {
    const createInTx = vi.fn().mockResolvedValue({ id: "cloned-1" });
    const mockDb = {
      event: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([
            {
              id: "tpl-w",
              name: "Workshop Template",
              year: 2026,
              type: null,
              category: "WORKSHOP",
              dayLabel: "DAY2",
              date: null,
              endDate: null,
              description: null,
              rulesUrl: null,
              coordinatorName: null,
              coordinatorPhone: null,
              trainerName: "Dr. Volt",
              contactName: null,
              contactPhone: null,
              participationMode: "INDIVIDUAL",
              isAllDay: false,
              teamMinSize: null,
              teamMaxSize: null,
              maxTeams: null,
              maxParticipants: 60,
            },
          ])
          .mockResolvedValueOnce([]),
      },
      $transaction: vi.fn(async (cb: (tx: any) => Promise<number>) =>
        cb({
          event: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: createInTx,
          },
        })
      ),
    } as any;

    const result = await cloneTemplateEventsToYear({
      db: mockDb,
      templateYear: 2026,
      targetYear: 2027,
    });

    expect(result.created).toBe(1);
    expect(createInTx).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: "Workshop Template",
          category: "WORKSHOP",
        }),
      })
    );
  });
});
