'use server'

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/session";
import { ALLOWED_ACCOMMODATION_DAYS } from "@/lib/pricing";
import { getActiveYear } from "@/lib/edition";

const AccommodationSchema = z.object({
  days: z
    .array(z.enum(ALLOWED_ACCOMMODATION_DAYS))
    .min(1, "Select at least one day")
    .max(ALLOWED_ACCOMMODATION_DAYS.length)
    .transform((items) => Array.from(new Set(items))),
});

export async function registerAccommodation(data: unknown) {
  const session = await getSession();
  if (!session?.userId) {
    return { success: false, error: "Please log in to request accommodation." };
  }

  const result = AccommodationSchema.safeParse(data);
  if (!result.success) {
    return { success: false, error: "Please select valid accommodation day(s)." };
  }

  try {
    const userId = String(session.userId);

    const outcome = await prisma.$transaction(async (tx) => {
      const activeYear = getActiveYear();
      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          payment: { select: { status: true, year: true } },
          accommodation: { select: { id: true } },
        },
      });

      if (!user || user.payment?.status !== "VERIFIED" || user.payment?.year !== activeYear) {
        return { success: false as const, error: "Verified payment for the current year is required for accommodation." };
      }

      if (user.accommodation) {
        return { success: false as const, error: "You have already requested accommodation." };
      }

      await tx.accommodation.create({
        data: {
          userId,
          days: result.data.days,
        },
      });

      return { success: true as const };
    });

    if (outcome.success) {
      revalidatePath("/accommodation");
    }
    return outcome;
  } catch (error) {
    console.error("Accommodation Error:", error);
    return { success: false, error: "Failed to register request." };
  }
}
