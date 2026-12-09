"use client";

import { explainAction, type ExplainedError } from "@/lib/errors";

/**
 * The one way the app shows a problem: a plain sentence saying what happened and what to do,
 * plus a link when there's one thing to do about it (e.g. the faucet). Give it the error itself
 * or a message; raw technical text never gets through (see humanize()).
 */
export function ErrorNote({ error, action }: { error: unknown; action?: ExplainedError["action"] }) {
  if (error === null || error === undefined || error === "" || error === false) return null;
  const e = explainAction(error);
  const link = action ?? e.action;
  return (
    <p className="err" role="alert">
      {e.text}
      {link && (
        <>
          {" "}
          <a href={link.href} target="_blank" rel="noreferrer">
            {link.label} →
          </a>
        </>
      )}
    </p>
  );
}
