"use client";

import { ErrorNote } from "@/components/ErrorNote";
import { humanize, serviceError, unreachable } from "@/lib/errors";
import { motion } from "framer-motion";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { agentUrl } from "@/lib/env";
import { short } from "@/lib/order";
import { fmt, store } from "@/lib/qagent";
import { toast } from "./Toasts";

type Reply = {
  intent: "pay" | "rules" | "question" | "other";
  answer: string;
  warnings?: string[];
  invoice?: { ref: string; payeeName: string; payTo: string; amount: string };
  check?: { ok: boolean; needsApproval: boolean; reason: string } | { error: string };
  queued?: number;
  plan?: { changes: unknown[]; notes: string[] };
  error?: string;
};

const EXAMPLES = [
  "How much has the agent paid today?",
  "Why was the last invoice refused?",
  "Pay Mama Nkechi Provisions 0.15 for MNP-120",
  "Make the agent ask me before paying above 0.8",
  "Abeg pause the agent",
];
const ADMIN = "qagent:admin-token";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type SR = any;

/** One box for plain language: ask about the vault, ask it to pay someone, or change the rules. */
export function AskBar({ allowAdminActions = false }: { allowAdminActions?: boolean } = {}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<Reply | null>(null);
  const [asked, setAsked] = useState("");
  const [token, setToken] = useState("");
  const [listening, setListening] = useState(false);
  const [canListen, setCanListen] = useState(false);
  const rec = useRef<SR>(null);

  useEffect(() => {
    setToken(store.get<string>(ADMIN, ""));
    const w = window as unknown as { SpeechRecognition?: SR; webkitSpeechRecognition?: SR };
    setCanListen(Boolean(w.SpeechRecognition || w.webkitSpeechRecognition));
  }, []);

  function listen() {
    const w = window as unknown as { SpeechRecognition?: SR; webkitSpeechRecognition?: SR };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return;
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new Ctor();
    r.lang = "en-NG";
    r.interimResults = true;
    r.onresult = (e: SR) => setText(Array.from(e.results as ArrayLike<SR>).map((x: SR) => x[0].transcript).join(""));
    r.onend = () => setListening(false);
    r.onerror = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  }

  async function send(q: string, queue = false) {
    if (!agentUrl) {
      setAsked(q);
      setReply({ intent: "other", answer: "", error: "QAgent chat is not connected on this deployment." });
      return;
    }
    setBusy(true);
    if (!queue) setReply(null);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (queue && token) headers.authorization = `Bearer ${token}`;
      const res = await fetch(`${agentUrl}/api/ask`, { method: "POST", headers, body: JSON.stringify({ text: q, queue }) }).catch(() => {
        throw new Error(unreachable("agent"));
      });
      const body = (await res.json().catch(() => ({}))) as Reply;
      if (!res.ok || !body.intent) throw new Error(serviceError("agent", res.ok ? 502 : res.status, body.error));
      setReply(body);
      setAsked(q);
      if (queue) {
        if (body.queued) toast({ tone: "good", title: `Sent to the agent: ${body.invoice?.ref}`, detail: "The agent starts on it right away, inside the vault's rules" });
        else toast({ tone: "bad", title: "Not sent", detail: "The agent didn't accept it. Check the admin token, then try again." });
      }
    } catch (e) {
      setReply({ intent: "other", answer: "", error: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }

  const check = reply?.check && "ok" in reply.check ? reply.check : null;
  return (
    <motion.section className="card ask" aria-label="Ask QAgent" whileHover={{ y: -2 }} transition={{ duration: 0.2 }}>
      <h2>Ask QAgent</h2>
      <p className="sub">Type or say it in plain words, in English or Pidgin. It can answer, pay a supplier, or change the rules, and the vault checks every step.</p>
      {!agentUrl && <p className="faint" role="status">Chat is not connected here yet. The example prompts are still available to explore.</p>}
      <form
        className="ask-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) send(text.trim());
        }}
      >
        <input className="field" value={text} onChange={(e) => setText(e.target.value)} placeholder="e.g. Pay Mama Nkechi 0.2 for the rice" enterKeyHint="send" />
        {canListen && (
          <button type="button" className={`btn secondary mic ${listening ? "on" : ""}`} onClick={listen} aria-label={listening ? "Stop listening" : "Speak"}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <rect x="9" y="3" width="6" height="12" rx="3" />
              <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
        )}
        <button type="submit" className="btn" disabled={busy || !agentUrl || !text.trim()}>
          {busy ? "…" : "Ask"}
        </button>
      </form>
      {!reply && (
        <div className="chips" style={{ marginTop: 10 }}>
          {EXAMPLES.map((e) => (
            <button key={e} type="button" onClick={() => setText(e)}>
              {e}
            </button>
          ))}
        </div>
      )}

      {reply && (
        <div className="ask-reply">
          <ErrorNote error={reply.error} />
          {reply.answer && <p className="ask-answer">{reply.answer}</p>}

          {reply.intent === "pay" && reply.invoice && (
            <div className="stack" style={{ gap: 10 }}>
              <dl className="kv">
                <dt>Pay</dt>
                <dd>{reply.invoice.payeeName}</dd>
                <dt>Wallet</dt>
                <dd className="mono">{short(reply.invoice.payTo)}</dd>
                <dt>Amount</dt>
                <dd className="num">{fmt(BigInt(reply.invoice.amount))} tUSD8</dd>
                <dt>Invoice</dt>
                <dd>{reply.invoice.ref}</dd>
              </dl>
              {reply.warnings && reply.warnings.length > 0 && (
                <span className="flags">
                  {reply.warnings.map((w) => (
                    <span key={w} className="flag">⚠ {w}</span>
                  ))}
                </span>
              )}
              {check ? (
                <p className={check.ok ? (check.needsApproval ? "warn-text" : "good-text") : "err"}>
                  {check.ok
                    ? check.needsApproval
                      ? "The vault would hold this for your approval."
                      : "The live vault says it would pay this."
                    : `The live vault would refuse this: ${humanize(check.reason)}`}
                </p>
              ) : (
                reply.check && <p className="faint">Couldn&apos;t ask the vault just now.</p>
              )}
              {reply.queued ? (
                <p className="good-text">Sent to the agent as invoice #{reply.queued}. Watch it in &ldquo;What the agent did&rdquo;.</p>
              ) : (
                check?.ok &&
                (allowAdminActions ? (
                  <div className="form">
                    {!store.get<string>(ADMIN, "") && (
                      <input
                        className="field"
                        type="password"
                        autoComplete="off"
                        placeholder="Admin token (saved on this phone)"
                        value={token}
                        onChange={(e) => setToken(e.target.value.trim())}
                      />
                    )}
                    <button
                      type="button"
                      className="btn"
                      disabled={busy || !token}
                      onClick={() => {
                        store.set(ADMIN, token);
                        send(asked, true);
                      }}
                    >
                      Send to the agent to pay
                    </button>
                  </div>
                ) : (
                  <p className="faint">
                    To send this bill, open <Link href="/dashboard">the owner dashboard</Link>.
                  </p>
                ))
              )}
            </div>
          )}

          {reply.intent === "rules" && (
            <Link className="btn secondary" href={`/rules?ask=${encodeURIComponent(asked)}`}>
              Review {reply.plan?.changes.length ?? ""} change{reply.plan?.changes.length === 1 ? "" : "s"} and sign →
            </Link>
          )}

          <button type="button" className="btn ghost small" style={{ marginTop: 8 }} onClick={() => { setReply(null); setText(""); }}>
            Ask something else
          </button>
        </div>
      )}
    </motion.section>
  );
}
