import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  findSubmission: vi.fn(),
  findManySubmissions: vi.fn(),
  updateSubmission: vi.fn(),
  updateManySubmissions: vi.fn(),
  sendEmail: vi.fn(),
  rateLimit: vi.fn(),
  revalidatePath: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/rate-limit", () => ({
  createRateLimiter: () => ({ limit: mocks.rateLimit }),
}));
vi.mock("@/server/services/email.service", () => ({
  sendPaperSelectionResultEmail: mocks.sendEmail,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    paperSubmission: {
      findUnique: mocks.findSubmission,
      findMany: mocks.findManySubmissions,
      update: mocks.updateSubmission,
      updateMany: mocks.updateManySubmissions,
    },
  },
}));

import {
  publishSelectionResults,
  setAbstractDeadline,
  setPresentationDeadline,
  updateSelectionStatus,
} from "@/server/actions/paper-submission";

const adminSession = { userId: "admin-1", role: "ADMIN" };

describe("paper submission actions", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset());
    mocks.getSession.mockResolvedValue(adminSession);
    mocks.rateLimit.mockResolvedValue({ success: true });
  });

  it("rejects an invalid selection status before touching the database", async () => {
    const result = await updateSelectionStatus({
      submissionId: "sub-1",
      eventId: "event-1",
      status: "NOT_A_STATUS",
    });

    expect(result.success).toBe(false);
    expect(mocks.getSession).not.toHaveBeenCalled();
    expect(mocks.updateSubmission).not.toHaveBeenCalled();
  });

  it("rejects oversized selection notes and invalid ids", async () => {
    expect(
      (await updateSelectionStatus({
        submissionId: "sub-1",
        eventId: "event-1",
        status: "SELECTED",
        note: "x".repeat(1001),
      })).success
    ).toBe(false);

    expect(
      (await updateSelectionStatus({
        submissionId: "",
        eventId: "event-1",
        status: "SELECTED",
      })).success
    ).toBe(false);
  });

  it("updates a submission for a valid admin request", async () => {
    mocks.findSubmission.mockResolvedValue({ id: "sub-1", eventId: "event-1" });
    mocks.updateSubmission.mockResolvedValue({});

    const result = await updateSelectionStatus({
      submissionId: "sub-1",
      eventId: "event-1",
      status: "SELECTED",
      note: "Great abstract",
    });

    expect(result).toMatchObject({ success: true });
    expect(mocks.updateSubmission).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "sub-1" },
        data: expect.objectContaining({
          selectionStatus: "SELECTED",
          selectedBy: "admin-1",
          selectionNote: "Great abstract",
        }),
      })
    );
  });

  it("rate-limits publishing selection results", async () => {
    mocks.rateLimit.mockResolvedValue({ success: false });

    const result = await publishSelectionResults({ eventId: "event-1" });

    expect(result).toMatchObject({ success: false });
    expect(mocks.findManySubmissions).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
  });

  it("rejects invalid deadlines before updating submissions", async () => {
    expect(
      (await setAbstractDeadline({ eventId: "event-1", deadline: "not-a-date" })).success
    ).toBe(false);
    expect(
      (await setPresentationDeadline({ eventId: "event-1", deadline: "not-a-date" })).success
    ).toBe(false);
    expect(mocks.updateManySubmissions).not.toHaveBeenCalled();
  });
});
