import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  findUser: vi.fn(),
  findAssignment: vi.fn(),
  findEvent: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock("@/auth", () => ({
  auth: mocks.auth,
  signOut: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    eventStaffAssignment: { findFirst: mocks.findAssignment },
    event: { findUnique: mocks.findEvent },
  },
}));

import {
  checkCanManageRegistrations,
  checkEventStaff,
  getSession,
} from "@/lib/session";

function token(overrides: Record<string, unknown> = {}) {
  return {
    user: {
      id: "user-1",
      role: "VOLUNTEER",
      sessionVersion: 2,
      ...overrides,
    },
  };
}

function dbUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    role: "VOLUNTEER",
    firstName: "Ada",
    lastName: "Lovelace",
    email: "ada@example.com",
    sessionVersion: 2,
    ...overrides,
  };
}

describe("getSession", () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.findUser.mockReset();
    mocks.findAssignment.mockReset();
    mocks.findEvent.mockReset();
  });

  it("returns null without an authenticated token", async () => {
    mocks.auth.mockResolvedValue(null);

    await expect(getSession()).resolves.toBeNull();
    expect(mocks.findUser).not.toHaveBeenCalled();
  });

  it("rejects a token whose user row no longer exists", async () => {
    mocks.auth.mockResolvedValue(token());
    mocks.findUser.mockResolvedValue(null);

    await expect(getSession()).resolves.toBeNull();
  });

  it("rejects a stale token after a session version bump", async () => {
    mocks.auth.mockResolvedValue(token({ sessionVersion: 1 }));
    mocks.findUser.mockResolvedValue(dbUser({ sessionVersion: 2 }));

    await expect(getSession()).resolves.toBeNull();
  });

  it("rejects a token whose role no longer matches the database", async () => {
    mocks.auth.mockResolvedValue(token({ role: "ADMIN" }));
    mocks.findUser.mockResolvedValue(dbUser({ role: "PARTICIPANT" }));

    await expect(getSession()).resolves.toBeNull();
  });

  it("returns database-authoritative identity when token is valid", async () => {
    mocks.auth.mockResolvedValue(token());
    mocks.findUser.mockResolvedValue(dbUser());

    const session = await getSession();

    expect(session).toMatchObject({
      userId: "user-1",
      role: "VOLUNTEER",
      displayName: "Ada Lovelace",
      email: "ada@example.com",
    });
    expect(session?.user).toMatchObject({
      id: "user-1",
      role: "VOLUNTEER",
      name: "Ada Lovelace",
      email: "ada@example.com",
    });
  });
});

describe("checkEventStaff", () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.findUser.mockReset();
    mocks.findAssignment.mockReset();
    mocks.findEvent.mockReset();
  });

  it("denies unauthenticated callers", async () => {
    mocks.auth.mockResolvedValue(null);

    await expect(checkEventStaff("event-1")).resolves.toMatchObject({
      allowed: false,
    });
  });

  it("allows admins without requiring an event assignment", async () => {
    mocks.auth.mockResolvedValue(token({ role: "ADMIN" }));
    mocks.findUser.mockResolvedValue(dbUser({ role: "ADMIN" }));

    await expect(checkEventStaff("event-1")).resolves.toMatchObject({
      allowed: true,
    });
    expect(mocks.findAssignment).not.toHaveBeenCalled();
  });

  it("requires a matching staff assignment for the specific event", async () => {
    mocks.auth.mockResolvedValue(token());
    mocks.findUser.mockResolvedValue(dbUser());
    mocks.findAssignment.mockResolvedValueOnce(null);

    await expect(checkEventStaff("event-1")).resolves.toMatchObject({
      allowed: false,
    });

    mocks.findAssignment.mockResolvedValueOnce({ id: "assignment-1" });
    await expect(checkEventStaff("event-1")).resolves.toMatchObject({
      allowed: true,
    });
    expect(mocks.findAssignment).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          eventId: "event-1",
          userId: "user-1",
          staffRole: "VOLUNTEER",
        },
      })
    );
  });

  it("denies participants even if an assignment row exists", async () => {
    mocks.auth.mockResolvedValue(token({ role: "PARTICIPANT" }));
    mocks.findUser.mockResolvedValue(dbUser({ role: "PARTICIPANT" }));

    await expect(checkEventStaff("event-1")).resolves.toMatchObject({
      allowed: false,
    });
    expect(mocks.findAssignment).not.toHaveBeenCalled();
  });
});

describe("checkCanManageRegistrations", () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.findUser.mockReset();
    mocks.findAssignment.mockReset();
  });

  it("denies volunteers even if an assignment row exists", async () => {
    mocks.auth.mockResolvedValue(token({ role: "VOLUNTEER" }));
    mocks.findUser.mockResolvedValue(dbUser({ role: "VOLUNTEER" }));

    await expect(checkCanManageRegistrations("event-1")).resolves.toMatchObject({
      allowed: false,
    });
    expect(mocks.findAssignment).not.toHaveBeenCalled();
  });

  it("requires a coordinator assignment for the specific event", async () => {
    mocks.auth.mockResolvedValue(token({ role: "COORDINATOR" }));
    mocks.findUser.mockResolvedValue(dbUser({ role: "COORDINATOR" }));
    mocks.findAssignment.mockResolvedValueOnce(null);

    await expect(checkCanManageRegistrations("event-1")).resolves.toMatchObject({
      allowed: false,
    });

    mocks.findAssignment.mockResolvedValueOnce({ id: "assignment-1" });
    await expect(checkCanManageRegistrations("event-1")).resolves.toMatchObject({
      allowed: true,
    });
    expect(mocks.findAssignment).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: {
          eventId: "event-1",
          userId: "user-1",
          staffRole: "COORDINATOR",
        },
      })
    );
  });
});
