import { getActiveYear } from "@/lib/edition";
import {
  getEventAvailabilityCounts,
  getPublicEventsForYear,
  type PublicEventRecord,
} from "@/server/repositories/event.repository";
import type { SourceReference } from "./types";

export type StructuredIntent =
  | "schedule"
  | "availability"
  | "registration_status";

export interface StructuredEvidence {
  source: SourceReference;
  text: string;
}

export interface StructuredDataResult {
  evidence: StructuredEvidence[];
  notes: string[];
}

const SCHEDULE_PATTERN =
  /\b(when|what\s+time|what\s+date|what\s+day|which\s+day|schedule|timings?|start|starts|starting|begin|begins|ending|ends|date\s+of|event\s+date)\b/;
const AVAILABILITY_PATTERN =
  /\b(slots?|seats?|availability|available|capacity|is\s+it\s+full|still\s+open|remaining|how\s+many\s+teams|how\s+many\s+participants|maximum\s+(?:number\s+of\s+)?(?:teams|participants)|max\s+(?:teams|participants))\b/;
const REGISTRATION_PATTERN = /\b(registrations?|register|registering)\b/;
const REGISTRATION_STATUS_PATTERN =
  /\b(open|opened|opening|closed|close|closing|status|currently|still|deadline|last\s+date)\b/;

export function detectStructuredIntents(question: string): StructuredIntent[] {
  const text = question.toLowerCase();
  const intents: StructuredIntent[] = [];
  if (SCHEDULE_PATTERN.test(text)) intents.push("schedule");
  if (AVAILABILITY_PATTERN.test(text)) intents.push("availability");
  if (REGISTRATION_PATTERN.test(text) && REGISTRATION_STATUS_PATTERN.test(text)) {
    intents.push("registration_status");
  }
  return intents;
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function findMentionedEvents(
  question: string,
  events: PublicEventRecord[]
): PublicEventRecord[] {
  const haystack = ` ${normalizeForMatch(question)} `;
  return events.filter((event) => {
    const name = normalizeForMatch(event.name);
    if (!name) return false;
    return haystack.includes(` ${name} `);
  });
}

const dateTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "full",
  timeStyle: "short",
  timeZone: "Asia/Kolkata",
});

const dateFormatter = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "full",
  timeZone: "Asia/Kolkata",
});

function validDate(value: Date | null | undefined): Date | null {
  if (!value) return null;
  return Number.isNaN(value.getTime()) ? null : value;
}

export function formatEventDate(
  value: Date | null | undefined,
  allDay = false
): string | null {
  const date = validDate(value);
  if (!date) return null;
  return allDay ? dateFormatter.format(date) : dateTimeFormatter.format(date);
}

function publicEventSource(
  event: PublicEventRecord,
  kind: string,
  section: string
): SourceReference {
  return {
    documentId: `structured:event:${event.id}:${kind}`,
    title: `Event data: ${event.name} (${event.year})`,
    section,
  };
}

function buildScheduleEvidence(event: PublicEventRecord): StructuredEvidence | null {
  const lines: string[] = [`Event: ${event.name} (${event.year})`];
  if (event.dayLabel) lines.push(`Day label: ${event.dayLabel}`);
  const start = formatEventDate(event.date, event.isAllDay);
  const end = formatEventDate(event.endDate, event.isAllDay);
  if (start) lines.push(`Start: ${start}${event.isAllDay ? " (all day)" : ""}`);
  if (end) lines.push(`End: ${end}${event.isAllDay ? " (all day)" : ""}`);
  if (!start && !end && !event.dayLabel) return null;
  if (!event.isActive) {
    lines.push(`Status: marked inactive for ${event.year}`);
  }
  return {
    source: publicEventSource(event, "schedule", "Schedule"),
    text: lines.join("\n"),
  };
}

async function buildAvailabilityEvidence(
  event: PublicEventRecord
): Promise<StructuredEvidence | null> {
  const lines: string[] = [`Event: ${event.name} (${event.year})`];
  if (!event.isActive) {
    lines.push(`Status: marked inactive for ${event.year}, so it is not currently open.`);
  }
  const hasParticipantLimit = event.maxParticipants != null;
  const hasTeamLimit = event.maxTeams != null;
  if (!hasParticipantLimit && !hasTeamLimit) {
    lines.push("Published participant or team capacity limit: not specified in event data.");
    return {
      source: publicEventSource(event, "availability", "Availability"),
      text: lines.join("\n"),
    };
  }

  const counts = await getEventAvailabilityCounts(event.id);

  if (hasParticipantLimit) {
    const remaining = Math.max(0, event.maxParticipants! - counts.participantCount);
    lines.push(
      `Participants registered: ${counts.participantCount}`,
      `Maximum participants: ${event.maxParticipants}`,
      `Remaining participant slots: ${remaining}`
    );
  } else {
    lines.push(
      `Participants registered: ${counts.participantCount}`,
      "Published maximum participants: not specified in event data."
    );
  }

  if (hasTeamLimit) {
    const remaining = Math.max(0, event.maxTeams! - counts.teamCount);
    lines.push(
      `Teams formed: ${counts.teamCount}`,
      `Maximum teams: ${event.maxTeams}`,
      `Remaining team slots: ${remaining}`
    );
  } else {
    lines.push(
      `Teams formed: ${counts.teamCount}`,
      "Published maximum teams: not specified in event data."
    );
  }

  return {
    source: publicEventSource(event, "availability", "Availability"),
    text: lines.join("\n"),
  };
}

export async function getStructuredDataContext(
  question: string
): Promise<StructuredDataResult> {
  const intents = detectStructuredIntents(question);
  if (intents.length === 0) return { evidence: [], notes: [] };

  const year = getActiveYear();
  let events: PublicEventRecord[];
  try {
    events = await getPublicEventsForYear(year);
  } catch (error) {
    console.error("[StructuredData] Failed to load events:", error);
    return {
      evidence: [],
      notes: ["Live event data is currently unavailable."],
    };
  }

  const mentioned = findMentionedEvents(question, events);
  const evidence: StructuredEvidence[] = [];
  const notes: string[] = [];
  const seenSources = new Set<string>();
  const pushEvidence = (item: StructuredEvidence | null) => {
    if (!item) return;
    if (seenSources.has(item.source.documentId)) return;
    seenSources.add(item.source.documentId);
    evidence.push(item);
  };

  for (const intent of intents) {
    if (intent === "schedule") {
      if (mentioned.length > 0) {
        for (const event of mentioned) {
          const item = buildScheduleEvidence(event);
          if (item) {
            pushEvidence(item);
          } else {
            notes.push(
              `No published schedule or date is recorded for ${event.name} (${year}).`
            );
          }
        }
      } else {
        const activeWithDates = events.filter(
          (event) => event.isActive && (event.date || event.dayLabel || event.endDate)
        );
        if (activeWithDates.length > 0) {
          const lines = activeWithDates.map((event) => {
            const parts: string[] = [];
            if (event.dayLabel) parts.push(event.dayLabel);
            const start = formatEventDate(event.date, event.isAllDay);
            const end = formatEventDate(event.endDate, event.isAllDay);
            if (start) parts.push(`starts ${start}`);
            if (end) parts.push(`ends ${end}`);
            return `- ${event.name}: ${parts.join(", ")}`;
          });
          pushEvidence({
            source: {
              documentId: `structured:event-schedule:${year}`,
              title: `Event schedule (${year})`,
              section: "Schedule",
            },
            text: `Active event schedule for ${year}:\n${lines.join("\n")}`,
          });
        } else {
          notes.push(`No published event schedule is recorded for ${year}.`);
        }
      }
      continue;
    }

    if (intent === "availability") {
      if (mentioned.length === 0) {
        notes.push(
          "Live availability requires a specific event name; no matching event was identified."
        );
        continue;
      }
      for (const event of mentioned) {
        try {
          const item = await buildAvailabilityEvidence(event);
          pushEvidence(item);
        } catch (error) {
          console.error(
            `[StructuredData] Failed to load availability for ${event.id}:`,
            error
          );
          notes.push(`Live availability for ${event.name} is currently unavailable.`);
        }
      }
      continue;
    }

    if (intent === "registration_status") {
      if (mentioned.length > 0) {
        for (const event of mentioned) {
          if (!event.isActive) {
            notes.push(
              `${event.name} is marked inactive for ${year}, so it is not currently active for registration.`
            );
          } else {
            notes.push(
              `The system does not store a live registration open/closed status for ${event.name}, so current registration status cannot be confirmed.`
            );
          }
        }
      } else {
        notes.push(
          "The system does not store a live registration open/closed status, so current registration status cannot be confirmed."
        );
      }
    }
  }

  return { evidence, notes };
}
