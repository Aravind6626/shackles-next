import { Suspense } from "react";
import { getActiveYear } from "@/lib/edition";
import { getCachedPublicEventsByType } from "@/lib/cached-queries";
import EventCategoryPage from "@/components/features/EventCategoryPage";

export default async function SpecialEventsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeYear = getActiveYear();
  const resolvedParams = (await searchParams) ?? {};
  const serializedEvents = await getCachedPublicEventsByType(activeYear, "SPECIAL");

  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-500">Loading Special Events...</div>}>
      <EventCategoryPage
        category="SPECIAL"
        events={serializedEvents}
        inviteToken={typeof resolvedParams.inviteToken === "string" ? resolvedParams.inviteToken : undefined}
        teamCode={typeof resolvedParams.teamCode === "string" ? resolvedParams.teamCode : undefined}
      />
    </Suspense>
  );
}
