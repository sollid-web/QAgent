import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "QAgent",
    short_name: "QAgent",
    description: "Offline tUSD8 vouchers and a policy-guarded payments agent on QDay Aevum.",
    start_url: "/",
    scope: "/",
    orientation: "portrait",
    display: "standalone",
    background_color: "#0e0f12",
    theme_color: "#121317",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
    shortcuts: [
      { name: "Pay offline", url: "/rider" },
      { name: "Get paid", url: "/merchant" },
      { name: "Try to break it", url: "/try" },
    ],
  };
}
