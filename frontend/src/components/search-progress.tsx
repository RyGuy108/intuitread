import type { ReactNode } from "react";

import type { MapProgress, ServiceProgress } from "@/lib/api";
import { SOURCE_NAMES, searchGap } from "@/lib/search-gaps";
import { Check } from "./icons";

const NUMBER = new Intl.NumberFormat();
const counted = (n: number, noun: string) => `${NUMBER.format(n)} ${noun}${n === 1 ? "" : "s"}`;

export interface Step {
  key: string;
  label: string;
  /** What this step found or is working through, beside its label. */
  detail?: string | null;
  /** Shown under the step, such as the search services and what each is doing. */
  body?: ReactNode;
}

/** The steps of a search with the one running now marked. Screen readers hear only the step, not
 * every count that changes under it. */
export function SearchSteps({ steps, current, children }: { steps: Step[]; current: string; children?: ReactNode }) {
  const at = Math.max(0, steps.findIndex((step) => step.key === current));
  return (
    <div className="reviewProgress">
      <p className="visuallyHidden" role="status">
        {steps[at]?.label}
      </p>
      <ol>
        {steps.map((step, index) => (
          <li
            key={step.key}
            className={index < at ? "done" : index === at ? "now" : ""}
            aria-current={index === at ? "step" : undefined}
          >
            <span className="stageMark" aria-hidden>
              {index < at ? <Check /> : index === at ? <span className="spinner" /> : null}
            </span>
            <div>
              {step.label}
              {index <= at && step.detail && <span className="hint"> {step.detail}</span>}
              {index <= at && step.body}
            </div>
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}

/** Says above the results which search services failed, what that means for them and what to do. */
export function SearchGaps({
  answered,
  failed,
  problems,
  what: kind,
}: {
  answered: string[];
  failed: string[];
  problems: Record<string, string>;
  what: "review" | "map";
}) {
  const gap = searchGap(answered, failed, problems, kind);
  if (!gap) return null;
  return (
    <div className="reviewNote" role="status">
      <strong>{gap.what}</strong> {gap.effect}
      {gap.fixes.map((fix) => (
        <div key={fix}>{fix}</div>
      ))}
    </div>
  );
}

const SERVICE_ORDER = ["openalex", "semantic_scholar", "arxiv"];

/** Each search service, the search it is running now, and how many results it has returned. */
export function ServiceList({ services }: { services: Record<string, ServiceProgress> }) {
  const names = Object.keys(services).sort((a, b) => SERVICE_ORDER.indexOf(a) - SERVICE_ORDER.indexOf(b));
  if (!names.length) return null;
  return (
    <ul className="serviceList">
      {names.map((name) => {
        const service = services[name];
        return (
          <li key={name}>
            <span className="serviceName">{SOURCE_NAMES[name] ?? name}</span>
            <span className="serviceNow">
              {service.state === "searching"
                ? `Searching “${service.query}”`
                : service.state === "failed"
                  ? "Did not answer"
                  : "Finished"}
            </span>
            <span className="num">
              {service.found > 0 || service.state === "done" ? counted(service.found, "result") : ""}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** What the server is doing while it finds the papers for a reading map. */
export function MapSearchProgress({ progress, count }: { progress: MapProgress; count: number }) {
  const { queries, services, unique, shortlist } = progress;
  return (
    <SearchSteps
      current={progress.step}
      steps={[
        {
          key: "planning",
          label: "Wording the searches",
          detail: queries.length ? `${queries.length} written` : null,
        },
        {
          key: "searching",
          label: "Searching OpenAlex, Semantic Scholar and arXiv",
          detail: unique !== null ? `${counted(unique, "different paper")} found` : null,
          body: <ServiceList services={services} />,
        },
        { key: "citations", label: "Following citations from the closest matches" },
        { key: "checking", label: "Checking paper details against arXiv" },
        {
          key: "choosing",
          label: `Choosing up to ${count} papers and putting them in reading order`,
          detail: shortlist !== null ? `from a shortlist of ${shortlist}` : null,
        },
      ]}
    />
  );
}
