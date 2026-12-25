const DEFAULT_ONLINE_REGISTRATION_CLOSES_AT = "2027-01-01T00:00:00+05:30";

function parseConfiguredDate(raw: string | undefined, fallbackIso: string): Date {
  if (raw?.trim()) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date(fallbackIso);
}

export const ONLINE_REGISTRATION_CLOSES_AT = parseConfiguredDate(
  process.env.REGISTRATION_CLOSES_AT,
  DEFAULT_ONLINE_REGISTRATION_CLOSES_AT
);

export const ONSPOT_REGISTRATION_OPENS_AT = parseConfiguredDate(
  process.env.ONSPOT_REGISTRATION_OPENS_AT,
  ONLINE_REGISTRATION_CLOSES_AT.toISOString()
);

export type RegistrationWindowKind = "online" | "onspot";

export type RegistrationWindowResult =
  | { open: true }
  | { open: false; reason: string; opensAt?: Date; closesAt?: Date };

/**
 * Single server-side source of truth for symposium account registration windows.
 * Online registration closes at the configured deadline; on-spot registration
 * opens at that same deadline (or the configured override).
 */
export function getRegistrationWindow(
  kind: RegistrationWindowKind,
  now: Date = new Date(),
  options?: { closesAt?: Date; onspotOpensAt?: Date }
): RegistrationWindowResult {
  const closesAt = options?.closesAt ?? ONLINE_REGISTRATION_CLOSES_AT;
  const opensAt = options?.onspotOpensAt ?? ONSPOT_REGISTRATION_OPENS_AT;

  if (kind === "online") {
    if (now.getTime() >= closesAt.getTime()) {
      return {
        open: false,
        closesAt,
        reason: "Online registration is closed. Please use on-spot registration.",
      };
    }
    return { open: true };
  }

  if (now.getTime() < opensAt.getTime()) {
    return {
      open: false,
      opensAt,
      reason: "On-spot registration is not open yet. Please use online registration.",
    };
  }
  return { open: true };
}

export function isOnlineRegistrationOpen(now: Date = new Date()): boolean {
  return getRegistrationWindow("online", now).open;
}

export function isOnSpotRegistrationOpen(now: Date = new Date()): boolean {
  return getRegistrationWindow("onspot", now).open;
}
