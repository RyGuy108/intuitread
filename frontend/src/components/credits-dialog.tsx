"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { client, type Usage, type UsageHistory } from "@/lib/api";
import { parseBudget, saveBudget } from "@/lib/credit-budget";
import { amount, amountLeft, dollars, everyDay, inCredits, localDay, meterOf, taskName, TYPICAL } from "@/lib/credit-text";
import { loadCredits, setBudgetShown, useCredits, useBudget } from "@/lib/credits";

import { CreditBar } from "./credits";
import { Dialog } from "./dialog";
import { CoinIcon } from "./icons";

// Days and months come as dates without a time.
const DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const MONTH = new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" });
const RENEWS = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
const PAPERS_FIRST = 5;

/** The credits of this month: what is left, where they went, and what things use. */
export function CreditsDialog({ onClose }: { onClose: () => void }) {
  const usage = useCredits();
  const used = usage?.used;
  const [history, setHistory] = useState<UsageHistory | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => void loadCredits(), []);
  useEffect(() => {
    let cancelled = false;
    client.usageHistory(-new Date().getTimezoneOffset()).then(
      (found) => {
        if (cancelled) return;
        setHistory(found);
        setError(null);
      },
      (caught: Error) => !cancelled && setError(caught.message),
    );
    return () => {
      cancelled = true;
    };
  }, [used]);

  return (
    <Dialog title="Credits" className="creditsDialog" onClose={onClose}>
      {usage && <Balance usage={usage} />}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {!history && !error && <p className="hint">Adding it up…</p>}
      {history && usage && (
        <>
          {history.tasks.length > 0 && <Days history={history} />}
          <WhereTheyWent history={history} team={usage.people > 1} onClose={onClose} />
          <WhatThingsUse />
          {usage.plan && <Plans history={history} current={usage.plan} />}
          <Months history={history} />
          <p className="hint">
            {usage.usd_per_credit !== null && "One credit is one cent of what the AI models charge. "}
            Longer papers and harder questions use more. Reading, notes,
            search, figures and citations use none
            {!usage.plan && ", nor does anything answered on a ChatGPT plan or by a model of your own"}.
            {history.uncounted > 0 &&
              ` ${history.uncounted} ${history.uncounted === 1 ? "call is" : "calls are"} left out, as the model’s price isn’t known.`}
          </p>
        </>
      )}
    </Dialog>
  );
}

function Balance({ usage }: { usage: Usage }) {
  const budget = useBudget();
  const meter = meterOf(usage, budget);
  const limited = usage.plan !== null && usage.included !== null && usage.left !== null;
  const team = usage.people > 1;
  return (
    <section className={`creditBalance ${meter.state}`} aria-label="This month">
      <p className="creditTotal">
        <CoinIcon />
        <strong>{limited ? amountLeft(usage.left ?? 0) : amount(usage.used)}</strong>
        <span>{limited ? "credits left" : "credits used this month"}</span>
      </p>
      {meter.share !== null && <CreditBar share={meter.share} />}
      {limited ? (
        <>
          <p>
            {team ? `Your team of ${usage.people} shares the ${usage.plan} plan and has` : `You are on the ${usage.plan} plan and have`} used{" "}
            {amount(Math.min(usage.used, usage.included ?? 0))} of its {amount(usage.included ?? 0)} credits
            {usage.renews_at && ` this month. They start again on ${RENEWS.format(new Date(usage.renews_at))}`}.
            {usage.extra > 0 && ` You also have ${amountLeft(usage.extra)} extra, used after the plan’s, which stay until you use them.`}
          </p>
          <p>
            The AI has worked on {usage.papers} of {usage.papers_included} new papers this month.
            {usage.extra > 0 && " Your extra credits also cover papers beyond that."}
          </p>
          {meter.state === "out" && <p className="creditNotice">The AI is paused until then. Your papers, notes and saved answers stay open to you.</p>}
          {meter.state === "low" && <p className="creditNotice">Running low: enough for about {Math.floor((usage.left ?? 0) / TYPICAL.question)} more questions.</p>}
        </>
      ) : (
        <>
          <p>
            Nothing limits you on your own computer.
            {usage.usd_per_credit !== null && ` These credits are about ${dollars(usage.used * usage.usd_per_credit)} on your AI account.`}
          </p>
          <Budget budget={budget} />
          {meter.state !== "fine" && (
            <p className="creditNotice">{meter.state === "out" ? "You have used your monthly budget. The AI keeps working." : "You are close to your monthly budget."}</p>
          )}
        </>
      )}
    </section>
  );
}

/** Something to hold oneself to, where there is no plan. */
function Budget({ budget }: { budget: number | null }) {
  const [text, setText] = useState(budget === null ? "" : String(budget));
  const typed = parseBudget(text);
  const wrong = text.trim() !== "" && typed === null;
  const changed = typed !== budget && !wrong;
  return (
    <form
      className="creditBudget"
      onSubmit={(event) => {
        event.preventDefault();
        if (!changed) return;
        saveBudget(typed);
        setBudgetShown(typed);
      }}
    >
      <label>
        Monthly budget
        <input inputMode="numeric" value={text} placeholder="None" maxLength={9} aria-invalid={wrong} onChange={(event) => setText(event.target.value)} />
      </label>
      {changed && <button className="button small">{typed === null ? "Remove" : "Set"}</button>}
      <span className={wrong ? "error" : "hint"}>{wrong ? "Use a whole number." : "Fills the meter and warns you. It never stops the AI."}</span>
    </form>
  );
}

function Days({ history }: { history: UsageHistory }) {
  const days = everyDay(history.days, history.months[0].month, localDay(new Date()));
  const most = Math.max(...days.map((one) => one.credits));
  const peak = days.findIndex((one) => one.credits === most);
  const [over, setOver] = useState<number | null>(null);
  const shown = days[over ?? peak];
  return (
    <section aria-labelledby="credit-days">
      <h3 id="credit-days">By day</h3>
      <p className="creditDay">
        {over === null ? "Most on " : ""}
        {DAY.format(new Date(shown.day))}: <strong>{inCredits(shown.credits)}</strong>
      </p>
      <ol className="creditDays" onPointerLeave={() => setOver(null)}>
        {days.map(({ day, credits }, index) => (
          <li key={day} className={index === (over ?? peak) ? "on" : ""} onPointerEnter={() => setOver(index)}>
            <span className="visuallyHidden">
              {DAY.format(new Date(day))}: {inCredits(credits)}
            </span>
            <span className="creditColumn" style={{ height: `${most ? (credits / most) * 100 : 0}%` }} aria-hidden />
          </li>
        ))}
      </ol>
      <p className="creditAxis" aria-hidden>
        <span>{DAY.format(new Date(days[0].day))}</span>
        {days.length > 1 && <span>{DAY.format(new Date(days[days.length - 1].day))}</span>}
      </p>
    </section>
  );
}

interface Row {
  key: string;
  label: React.ReactNode;
  credits: number;
}

function Rows({ rows }: { rows: Row[] }) {
  const most = Math.max(...rows.map((row) => row.credits));
  return (
    <ul className="creditRows">
      {rows.map(({ key, label, credits }) => (
        <li key={key}>
          <span className="creditLabel">{label}</span>
          <CreditBar share={credits / most} />
          <span className="creditAmount">{amount(credits)}</span>
        </li>
      ))}
    </ul>
  );
}

function WhereTheyWent({ history, team, onClose }: { history: UsageHistory; team: boolean; onClose: () => void }) {
  const [all, setAll] = useState(false);
  const { tasks, papers, elsewhere } = history;
  if (!tasks.length) return <p className="hint">{team ? "You haven’t used any credits yourself this month." : "No credits used yet this month."}</p>;
  const shown = all ? papers : papers.slice(0, PAPERS_FIRST);
  return (
    <>
      <section aria-labelledby="credit-tasks">
        <h3 id="credit-tasks">{team ? "What you used them on" : "What used them"}</h3>
        <Rows rows={tasks.map(({ task, credits }) => ({ key: task, label: taskName(task), credits }))} />
      </section>
      <section aria-labelledby="credit-papers">
        <h3 id="credit-papers">By paper</h3>
        <Rows
          rows={[
            ...shown.map(({ paper_id, title, credits }) => ({
              key: paper_id,
              label: (
                <Link href={`/papers/${paper_id}`} title={title} onClick={onClose}>
                  {title}
                </Link>
              ),
              credits,
            })),
            ...(elsewhere > 0 ? [{ key: "elsewhere", label: "Not on one paper, or since deleted", credits: elsewhere }] : []),
          ]}
        />
        {papers.length > PAPERS_FIRST && (
          <button type="button" className="textButton" aria-expanded={all} onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${papers.length} papers`}
          </button>
        )}
      </section>
    </>
  );
}

function WhatThingsUse() {
  const rows = [
    ["A question or an explanation", `about ${TYPICAL.question}`],
    ["A Guide", `about ${TYPICAL.guide}`],
    ["An AI summary", `about ${TYPICAL.summary}`],
    ["A quick literature review", `about ${TYPICAL.review}`],
    ["A reading map or a draft check", "depends on its length"],
  ];
  return (
    <details>
      <summary>What things use</summary>
      <table className="costTable">
        <tbody>
          {rows.map(([what, credits]) => (
            <tr key={what}>
              <th scope="row">{what}</th>
              <td>{credits}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">With the recommended models, on papers of ordinary length. The first question on a paper uses more, as the AI reads all of it; opening a saved answer again uses none.</p>
    </details>
  );
}

function Plans({ history, current }: { history: UsageHistory; current: string }) {
  return (
    <details>
      <summary>Plans</summary>
      <table className="costTable creditPlans">
        <thead>
          <tr>
            <th scope="col">Each month</th>
            <th scope="col">Credits</th>
            <th scope="col">New papers</th>
          </tr>
        </thead>
        <tbody>
          {history.plans.map((plan) => (
            <tr key={plan.label} className={plan.label === current ? "current" : ""}>
              <th scope="row">
                {plan.label}
                {plan.label === current && <small>Your plan</small>}
                {plan.label === "Enterprise" && <small>For each person, shared by the team</small>}
              </th>
              <td>{amount(plan.credits)}</td>
              <td>{plan.papers}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint">Every plan has every feature. On Free, the AI stops as soon as the credits run out, even partway through an answer.</p>
    </details>
  );
}

function Months({ history }: { history: UsageHistory }) {
  // Months from before the first use say nothing.
  const last = history.months.findLastIndex((one) => one.credits > 0);
  if (last < 1) return null;
  return (
    <details>
      <summary>Earlier months</summary>
      <Rows rows={history.months.slice(1, last + 1).map(({ month, credits }) => ({ key: month, label: MONTH.format(new Date(month)), credits }))} />
    </details>
  );
}
