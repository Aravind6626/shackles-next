import type { PackageType, RegistrationType } from "@prisma/client";

export type PassConfig = {
  id: RegistrationType;
  label: string;
  amount: number;
  packageType: PackageType;
  codeSuffix: "G" | "W" | "C";
};

/**
 * Canonical server-side pricing and package mapping.
 * Never trust client-supplied `amount` or `packageType`.
 */
export const PASS_PRICING: Record<RegistrationType, PassConfig> = {
  GENERAL: {
    id: "GENERAL",
    label: "General",
    amount: 500,
    packageType: "EVENT_ONLY",
    codeSuffix: "G",
  },
  WORKSHOP: {
    id: "WORKSHOP",
    label: "Workshop",
    amount: 300,
    packageType: "WORKSHOP_ONLY",
    codeSuffix: "W",
  },
  COMBO: {
    id: "COMBO",
    label: "Combo",
    amount: 800,
    packageType: "COMBO",
    codeSuffix: "C",
  },
};

export const PASS_OPTIONS: PassConfig[] = [
  PASS_PRICING.GENERAL,
  PASS_PRICING.WORKSHOP,
  PASS_PRICING.COMBO,
];

export function resolvePassConfig(registrationType: RegistrationType): PassConfig {
  return PASS_PRICING[registrationType];
}

export const ALLOWED_ACCOMMODATION_DAYS = ["DAY1", "DAY2"] as const;
export type AccommodationDay = (typeof ALLOWED_ACCOMMODATION_DAYS)[number];
