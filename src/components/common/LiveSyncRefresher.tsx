"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

type Props = {
  intervalMs?: number;
};

/**
 * Lightweight visibility-aware polling refresher (replaces /api/live-sync SSE).
 */
export default function LiveSyncRefresher({ intervalMs = 15000 }: Props) {
  const router = useRouter();

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        router.refresh();
      }
    }, intervalMs);

    return () => {
      clearInterval(timer);
    };
  }, [intervalMs, router]);

  return null;
}
