"use client";

import { ErrorNote } from "@/components/ErrorNote";
import jsQR from "jsqr";
import { useEffect, useRef, useState } from "react";

/** Reads QR codes from the back camera, entirely on the device (no network). */
export function Scanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stream: MediaStream | undefined;
    let frame = 0;
    let done = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    const loop = () => {
      const v = video.current;
      if (done || !v || !ctx) return;
      if (v.readyState >= 2 && v.videoWidth) {
        canvas.width = v.videoWidth;
        canvas.height = v.videoHeight;
        ctx.drawImage(v, 0, 0);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (code?.data) {
          done = true;
          onResult(code.data);
          return;
        }
      }
      frame = requestAnimationFrame(loop);
    };

    navigator.mediaDevices
      ?.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      .then((s) => {
        stream = s;
        if (video.current) {
          video.current.srcObject = s;
          video.current.play().catch(() => undefined);
        }
        frame = requestAnimationFrame(loop);
      })
      .catch(() => setError("Camera not available. Paste the voucher code instead."));
    if (!navigator.mediaDevices) setError("Camera not available. Paste the voucher code instead.");

    return () => {
      done = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [onResult]);

  return (
    <div className="stack" style={{ gap: 10 }}>
      {error ? <ErrorNote error={error} /> : <video ref={video} className="scan" muted playsInline />}
      <button type="button" className="btn ghost small" onClick={onClose}>
        Stop camera
      </button>
    </div>
  );
}
