"use client";

import { useEffect, useState } from "react";

import { client, type AccountRow } from "@/lib/api";
import { amount, inCredits } from "@/lib/credit-text";
import { loadCredits } from "@/lib/credits";
import { calendarDay } from "@/lib/format";

/** Extra credits for anyone's account, for those who run a hosted copy. */
export function GiveCredits() {
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<AccountRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(
      () =>
        client.findAccounts(query).then(
          (rows) => {
            if (stale) return;
            setFound(rows);
            setError(null);
          },
          (caught: Error) => !stale && setError(caught.message),
        ),
      query ? 200 : 0,
    );
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="giveCredits">
      <input type="search" value={query} maxLength={300} aria-label="Find an account" placeholder="Find an account by email or name" onChange={(event) => setQuery(event.target.value)} />
      <p className="hint">One credit costs you one cent when it is used. Extra credits are used after the plan’s, and stay until then.</p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {found && !found.length && (
        <p className="hint" role="status">
          No account matches “{query.trim()}”.
        </p>
      )}
      {!!found?.length && (
        <ul aria-label={query.trim() ? "Accounts found" : "Newest accounts"}>
          {found.map((row) => (
            <Row key={row.id} row={row} onChanged={(next) => setFound((all) => all?.map((each) => (each.id === next.id ? next : each)) ?? null)} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ row, onChanged }: { row: AccountRow; onChanged: (row: AccountRow) => void }) {
  const [text, setText] = useState("100");
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; wrong?: boolean } | null>(null);
  const credits = /^\d{1,6}$/.test(text.trim()) ? Number(text) : 0;
  const valid = credits > 0 && credits <= 100_000;
  const who = row.name || row.email;

  async function give(change: number) {
    setBusy(true);
    setSaid(null);
    try {
      const next = await client.giveCredits(row.id, change);
      onChanged(next);
      const moved = Math.round((next.extra - row.extra) * 100) / 100;
      setSaid({ text: moved < 0 ? `Took back ${inCredits(-moved)}.` : `Added ${inCredits(moved)}.` });
      // It may be one's own.
      void loadCredits();
    } catch (caught) {
      setSaid({ text: (caught as Error).message, wrong: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li>
      <div>
        <p>
          <strong>{row.name || row.email}</strong>
        </p>
        {row.name && <p className="hint">{row.email}</p>}
        <p className="hint">
          {row.plan} plan · {amount(row.extra)} extra credits
        </p>
        {row.grants.map((grant) => (
          <p key={grant.created_at} className="hint">
            {grant.credits < 0 ? "−" : "+"}
            {amount(Math.abs(grant.credits))} {grant.starter ? "for a first step" : grant.by ? `by ${grant.by}` : "on the server"}, {calendarDay(grant.created_at)}
          </p>
        ))}
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !busy) void give(credits);
        }}
      >
        <input inputMode="numeric" value={text} maxLength={6} aria-label={`Credits for ${who}`} aria-invalid={!valid} onChange={(event) => setText(event.target.value)} />
        <button className="button small primary" disabled={!valid || busy}>
          Add
        </button>
        <button type="button" className="button small" disabled={!valid || busy || row.extra <= 0} onClick={() => void give(-credits)}>
          Take back
        </button>
      </form>
      {said && (
        <p className={said.wrong ? "error" : "status"} role={said.wrong ? "alert" : "status"}>
          {said.text}
        </p>
      )}
    </li>
  );
}
