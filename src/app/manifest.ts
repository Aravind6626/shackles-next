import type { MetadataRoute } from "next";
import { getActiveYear } from "@/lib/edition";

export default function manifest(): MetadataRoute.Manifest {
  const year = getActiveYear();

  return {
    id: `/manifest-${year}`,
    name: `Shackles ${year}`,
    short_name: "Shackles",
    description: `Official registration portal for Shackles Symposium ${year}.`,
    start_url: "/",
    display: "standalone",
    background_color: "#f9fafb",
    theme_color: "#111827",
    icons: [
      {
        src: "/pwa-icon.svg",
        sizes: "192x192",
        type: "image/svg+xml",
      },
      {
        src: "/pwa-icon.svg",
        sizes: "512x512",
        type: "image/svg+xml",
      },
    ],
  };
}
