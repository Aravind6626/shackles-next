import type { PackageType, RegistrationType } from "@prisma/client";

export type PassConfig = {
  id: RegistrationType;
  label: string;
  amount: number;
  packageType: PackageType;
  codeSuffix: "G" | "W" | "C";
  qrImage: string;
};

/**
 * Canonical server-side pricing and package mapping.
 * Never trust client-supplied `amount` or `packageType`.
 */
export const PASS_PRICING: Record<RegistrationType, PassConfig> = {
  GENERAL: {
    id: "GENERAL",
    label: "General",
    amount: 299,
    packageType: "EVENT_ONLY",
    codeSuffix: "G",
    qrImage: "/payment_request/299_qr.webp",
  },
  WORKSHOP: {
    id: "WORKSHOP",
    label: "Workshop",
    amount: 199,
    packageType: "WORKSHOP_ONLY",
    codeSuffix: "W",
    qrImage: "/payment_request/199_qr.webp",
  },
  COMBO: {
    id: "COMBO",
    label: "Combo",
    amount: 449,
    packageType: "COMBO",
    codeSuffix: "C",
    qrImage: "/payment_request/449_qr.webp",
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
