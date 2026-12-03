import { Suspense } from "react";
import { getActiveYear } from "@/lib/edition";
import { getCachedPublicEventsByType } from "@/lib/cached-queries";
import EventCategoryPage from "@/components/features/EventCategoryPage";

export default async function TechnicalEventsPage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeYear = getActiveYear();
  const resolvedParams = (await searchParams) ?? {};
  const serializedEvents = await getCachedPublicEventsByType(activeYear, "TECHNICAL");

  return (
    <Suspense fallback={<div className="p-8 text-center text-gray-500">Loading Technical Events...</div>}>
      <EventCategoryPage
        category="TECHNICAL"
        events={serializedEvents}
        inviteToken={typeof resolvedParams.inviteToken === "string" ? resolvedParams.inviteToken : undefined}
        teamCode={typeof resolvedParams.teamCode === "string" ? resolvedParams.teamCode : undefined}
      />
    </Suspense>
  );
}
