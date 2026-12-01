"use client";

import QRCode from "qrcode";
import { useEffect, useState } from "react";

/** A QR code drawn locally (no network), so it works offline. */
export function QR({ value, label }: { value: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(value, { errorCorrectionLevel: "M", margin: 1, width: 640 }).then((url) => live && setSrc(url));
    return () => {
      live = false;
    };
  }, [value]);
  return <div className="qr">{src && <img src={src} alt={label} />}</div>;
}
