import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicEventRecord } from "@/server/repositories/event.repository";

const mocks = vi.hoisted(() => ({
  getPublicEventsForYear: vi.fn(),
  getEventAvailabilityCounts: vi.fn(),
}));

vi.mock("@/lib/edition", () => ({
  getActiveYear: () => 2026,
}));

vi.mock("@/server/repositories/event.repository", () => ({
  getPublicEventsForYear: mocks.getPublicEventsForYear,
  getEventAvailabilityCounts: mocks.getEventAvailabilityCounts,
}));

import {
  detectStructuredIntents,
  findMentionedEvents,
  getStructuredDataContext,
} from "@/server/services/ai/structured-data.service";

const events = [
  {
    id: "evt-robo",
    name: "Robo Rumble",
    year: 2026,
    type: "TECHNICAL",
    category: "EVENT",
    dayLabel: "DAY 1",
    date: new Date("2026-10-23T04:30:00.000Z"),
    endDate: new Date("2026-10-23T06:30:00.000Z"),
    allDay: false,
    isActive: true,
    description: null,
    rulesUrl: "/rules/ROBO_RUMBLE.pdf",
    teamMinSize: 1,
    teamMaxSize: 4,
    maxTeams: 5,
    maxParticipants: 20,
  },
  {
    id: "evt-sky",
    name: "Sky Shot",
    year: 2026,
    type: "TECHNICAL",
    category: "EVENT",
    dayLabel: "DAY 2",
    date: new Date("2026-10-24T05:00:00.000Z"),
    endDate: null,
    allDay: false,
    isActive: true,
    description: null,
    rulesUrl: "/rules/SKY_SHOT.pdf",
    teamMinSize: 1,
    teamMaxSize: 2,
    maxTeams: null,
    maxParticipants: null,
  },
] as unknown as PublicEventRecord[];

describe("structured data intent detection", () => {
  it("detects schedule, availability, and registration status intents", () => {
    expect(
      detectStructuredIntents("What time does Robo Rumble start?")
    ).toEqual(["schedule"]);
    expect(
      detectStructuredIntents("How many slots are available for Robo Rumble?")
    ).toEqual(["availability"]);
    expect(
      detectStructuredIntents("Is registration currently open for Robo Rumble?")
    ).toEqual(["registration_status"]);
  });

  it("does not route document rule questions to structured data", () => {
    expect(
      detectStructuredIntents("What are the rules of Robo Rumble?")
    ).toEqual([]);
    expect(
      detectStructuredIntents("What is the team size for Robo Rumble?")
    ).toEqual([]);
    expect(
      detectStructuredIntents("What is the registration policy?")
    ).toEqual([]);
  });

  it("matches mentioned events case-insensitively and supports multiple events", () => {
    expect(
      findMentionedEvents("Compare robo rumble and SKY SHOT team sizes", events).map(
        (event) => event.id
      )
    ).toEqual(["evt-robo", "evt-sky"]);
    expect(findMentionedEvents("What are the rules of Film Quest?", events)).toEqual([]);
  });
});

describe("getStructuredDataContext", () => {
  beforeEach(() => {
    mocks.getPublicEventsForYear.mockReset();
    mocks.getEventAvailabilityCounts.mockReset();
    mocks.getPublicEventsForYear.mockResolvedValue(events);
    mocks.getEventAvailabilityCounts.mockResolvedValue({
      participantCount: 18,
      teamCount: 4,
    });
  });

  it("returns schedule evidence for a mentioned event", async () => {
    const result = await getStructuredDataContext(
      "What time does Robo Rumble start?"
    );
    expect(result.notes).toEqual([]);
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].source).toMatchObject({
      documentId: "structured:event:evt-robo:schedule",
      title: "Event data: Robo Rumble (2026)",
      section: "Schedule",
    });
    expect(result.evidence[0].text).toContain("Day label: DAY 1");
    expect(result.evidence[0].text).toContain("Start:");
  });

  it("returns availability evidence from live registration/team counts", async () => {
    const result = await getStructuredDataContext(
      "How many slots are available for Robo Rumble?"
    );
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].text).toContain("Participants registered: 18");
    expect(result.evidence[0].text).toContain("Remaining participant slots: 2");
    expect(result.evidence[0].text).toContain("Teams formed: 4");
    expect(result.evidence[0].text).toContain("Remaining team slots: 1");
  });

  it("reports registration open/closed status as unavailable when no reliable field exists", async () => {
    const result = await getStructuredDataContext(
      "Is registration currently open for Robo Rumble?"
    );
    expect(result.evidence).toEqual([]);
    expect(result.notes.join(" ")).toContain(
      "does not store a live registration open/closed status"
    );
  });

  it("returns an all-events schedule summary when no event is mentioned", async () => {
    const result = await getStructuredDataContext("When is the event schedule?");
    expect(result.evidence).toHaveLength(1);
    expect(result.evidence[0].source.documentId).toBe(
      "structured:event-schedule:2026"
    );
    expect(result.evidence[0].text).toContain("Robo Rumble");
    expect(result.evidence[0].text).toContain("Sky Shot");
  });

  it("asks for an event name for availability without an event", async () => {
    const result = await getStructuredDataContext("Are slots still available?");
    expect(result.evidence).toEqual([]);
    expect(result.notes.join(" ")).toContain("specific event name");
  });

  it("returns nothing when no structured intent is detected", async () => {
    const result = await getStructuredDataContext(
      "What are the rules of Robo Rumble?"
    );
    expect(result).toEqual({ evidence: [], notes: [] });
    expect(mocks.getPublicEventsForYear).not.toHaveBeenCalled();
  });
});
