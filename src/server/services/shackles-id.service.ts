import type { Prisma, RegistrationType } from "@prisma/client";

export type ShacklesIdChannel = "ONLINE" | "ON_SPOT";

export function getShacklesPrefix(input: { year: number; registrationType: RegistrationType }) {
  const yearShort = String(input.year % 100).padStart(2, "0");
  const typeSegment =
    input.registrationType === "WORKSHOP"
      ? "W"
      : input.registrationType === "COMBO"
      ? "C"
      : "G";

  return `SH${yearShort}${typeSegment}`;
}

export async function allocateShacklesId(input: {
  tx: Prisma.TransactionClient;
  year: number;
  registrationType: RegistrationType;
  startFrom?: number;
  channel?: ShacklesIdChannel;
}) {
  const requestedStart = Number.isFinite(input.startFrom)
    ? Math.max(1, Math.trunc(input.startFrom as number))
    : 1;
  // Separate counters so ON_SPOT floor (500) never jumps ONLINE IDs past 500.
  const channel: ShacklesIdChannel =
    input.channel ?? (requestedStart >= 500 ? "ON_SPOT" : "ONLINE");

  let sequence = await input.tx.shacklesIdSequence.upsert({
    where: {
      year_registrationType_channel: {
        year: input.year,
        registrationType: input.registrationType,
        channel,
      },
    },
    update: {
      lastIssued: {
        increment: 1,
      },
    },
    create: {
      year: input.year,
      registrationType: input.registrationType,
      channel,
      lastIssued: requestedStart,
    },
    select: {
      lastIssued: true,
    },
  });

  if (sequence.lastIssued < requestedStart) {
    sequence = await input.tx.shacklesIdSequence.update({
      where: {
        year_registrationType_channel: {
          year: input.year,
          registrationType: input.registrationType,
          channel,
        },
      },
      data: {
        lastIssued: requestedStart,
      },
      select: {
        lastIssued: true,
      },
    });
  }

  const prefix = getShacklesPrefix({
    year: input.year,
    registrationType: input.registrationType,
  });

  return `${prefix}${String(sequence.lastIssued).padStart(3, "0")}`;
}
