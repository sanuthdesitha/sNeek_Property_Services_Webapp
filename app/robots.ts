import type { MetadataRoute } from "next";
import { isBetaSite } from "@/lib/site/beta";

// Read at request time: the same image serves the live site and the beta site.
export const dynamic = "force-dynamic";

const BASE_URL = process.env.NEXT_PUBLIC_SITE_URL || "https://sneekproservices.com.au";

export default function robots(): MetadataRoute.Robots {
  // The beta site is a test copy: nothing on it is for search engines.
  if (isBetaSite()) return { rules: [{ userAgent: "*", disallow: "/" }] };
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: [
          "/admin/",
          "/client/",
          "/cleaner/",
          "/laundry/",
          "/api/",
          "/login",
          "/register",
        ],
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
  };
}
