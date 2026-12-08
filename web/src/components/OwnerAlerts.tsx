"use client";

import { useEffect, useState } from "react";
import { alertConsentMessage as consentMessage } from "@aevum-kit/aevum";
import { toHex } from "viem";
import { useAccount, useSignMessage } from "wagmi";
import { ErrorNote } from "@/components/ErrorNote";
import { agentUrl } from "@/lib/env";
import { useNetwork } from "@/lib/network";
import { callJson } from "@/lib/service";

function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const b = atob(b64u.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64u.length + 3) % 4));
  const out = new Uint8Array(new ArrayBuffer(b.length));
  for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
  return out;
}

type Support = "yes" | "no" | "ios-install" | "checking";

function support(): Support {
  if (typeof window === "undefined") return "checking";
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return ios && !standalone ? "ios-install" : "no";
  return "yes";
}

/**
 * Approval alerts on the owner's phone: a notification when a payment waits for approval, when a
 * payment to a wrong wallet is blocked, or when vouchers are redeemed unusually fast. The owner
 * signs once per phone (no transaction, no gas) so nobody else can sign a phone up.
 */
export function OwnerAlerts({ isOwner }: { isOwner: boolean }) {
  const { net } = useNetwork();
  const { address } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [can, setCan] = useState<Support>("checking");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState<"on" | "off" | "test" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    const s = support();
    setCan(s);
    if (s !== "yes" || !agentUrl) return;
    navigator.serviceWorker.getRegistration().then(async (reg) => {
      const sub = await reg?.pushManager.getSubscription();
      if (!sub) return;
      setEndpoint(sub.endpoint);
      const r = await callJson<{ subscribed: boolean }>("agent", `${agentUrl}/api/push/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ endpoint: sub.endpoint }),
      }).catch(() => null);
      setOn(Boolean(r?.subscribed));
    });
  }, []);

  if (!agentUrl || !net.vault) return null;

  async function turnOn() {
    setBusy("on");
    setError(null);
    setNote(null);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted")
        throw new Error(
          "Notifications are blocked for this site. Allow them in your browser's site settings (the icon left of the address), then tap the button again.",
        );
      const reg = (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js", { scope: "/" }));
      await navigator.serviceWorker.ready;
      const { publicKey } = await callJson<{ publicKey: string }>("agent", `${agentUrl}/api/push/key`);
      let sub = await reg.pushManager.getSubscription();
      if (sub && sub.options.applicationServerKey && toHex(new Uint8Array(sub.options.applicationServerKey)) !== toHex(keyBytes(publicKey))) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }).catch(() => {
        throw new Error("This browser couldn't set up notifications. Try Chrome on Android, or on iPhone add QAgent to your Home Screen first.");
      });
      const issuedAt = Math.floor(Date.now() / 1000);
      const signature = await signMessageAsync({ message: consentMessage({ vault: net.vault!, chainId: net.chain.id, endpoint: sub.endpoint, issuedAt }) });
      await callJson("agent", `${agentUrl}/api/push/subscribe`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ subscription: sub.toJSON(), address, signature, issuedAt }),
      });
      setEndpoint(sub.endpoint);
      setOn(true);
      setNote("Alerts are on for this phone. Send a test to check.");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    setError(null);
    try {
      await callJson("agent", `${agentUrl}/api/push/test`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }) });
      setNote("Test sent. It should appear on this phone within a few seconds.");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  async function turnOff() {
    setBusy("off");
    setError(null);
    try {
      await callJson("agent", `${agentUrl}/api/push/unsubscribe`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ endpoint }) });
      const reg = await navigator.serviceWorker.getRegistration();
      await (await reg?.pushManager.getSubscription())?.unsubscribe();
      setOn(false);
      setNote("Alerts are off for this phone.");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="alerts-box">
      {can === "ios-install" && <p className="faint">For alerts on iPhone: tap Share → Add to Home Screen, then open QAgent from the Home Screen and turn them on there.</p>}
      {can === "no" && <p className="faint">This browser can&apos;t show notifications. Use Chrome on Android, or Safari on iPhone from the Home Screen.</p>}
      {can === "yes" && !on && (
        <button type="button" className="btn secondary" disabled={!isOwner || busy !== null} onClick={turnOn}>
          {busy === "on" ? "Allow, then sign in your wallet…" : "Notify me on this phone when something needs me"}
        </button>
      )}
      {can === "yes" && !on && !isOwner && <p className="faint">Connect the owner wallet to turn alerts on.</p>}
      {can === "yes" && on && (
        <div className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <span className="status ok">alerts on</span>
          <button type="button" className="btn small secondary" disabled={busy !== null} onClick={test}>
            {busy === "test" ? "Sending…" : "Send a test"}
          </button>
          <button type="button" className="btn small ghost" disabled={busy !== null} onClick={turnOff}>
            Turn off
          </button>
        </div>
      )}
      {note && <p className="ok-text">{note}</p>}
      <ErrorNote error={error} />
    </div>
  );
}
