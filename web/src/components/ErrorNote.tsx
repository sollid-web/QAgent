"use client";

import type { ExplainedError } from "@/lib/errors";

/** An error sentence, plus the one thing to do about it when there is one (e.g. the faucet). */
export function ErrorNote({ error, action }: { error: string | null | undefined; action?: ExplainedError["action"] }) {
  if (!error) return null;
  return (
    <p className="err" role="alert">
      {error}
      {action && (
        <>
          {" "}
          <a href={action.href} target="_blank" rel="noreferrer">
            {action.label} →
          </a>
        </>
      )}
    </p>
  );
}
