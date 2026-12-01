import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "QAgent",
    short_name: "QAgent",
    description: "Offline tUSD8 vouchers and a policy-guarded payments agent on QDay Aevum.",
    start_url: "/merchant",
    display: "standalone",
    background_color: "#0e0f12",
    theme_color: "#0e0f12",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
