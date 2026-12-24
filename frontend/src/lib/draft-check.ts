/** Showing a draft's claims: how they are grouped, and what each group and citation is called. */

import type { ClaimEvidence, DraftClaim, DraftVerdict } from "./api";

/** In the order to go through them, the most worth a second look first. */
export const VERDICTS: Array<{ id: DraftVerdict; title: string; short: string; about: string }> = [
  {
    id: "differs",
    title: "The paper says something different",
    short: "Differs from the paper",
    about: "A sentence in the paper goes against the claim, or says less than the claim does.",
  },
  {
    id: "not_found",
    title: "Not found in the paper you cite",
    short: "Not found in the cited paper",
    about: "The paper is in your library, but no sentence that says this turned up. It may be there in very different words.",
  },
  {
    id: "uncited",
    title: "No citation, but you have a source",
    short: "No citation, source in your library",
    about: "Nothing is cited for this, and a paper in your library backs it.",
  },
  {
    id: "no_source",
    title: "No citation and no source found",
    short: "No citation, no source found",
    about: "Nothing is cited for this, and nothing in your library was found to back it.",
  },
  {
    id: "unchecked",
    title: "Could not be checked",
    short: "Not checked",
    about: "The paper you cite is not in your library, or has no text to search. Add its PDF and check again.",
  },
  {
    id: "supported",
    title: "Supported by the paper you cite",
    short: "Supported",
    about: "",
  },
];

export const verdictOf = (id: DraftVerdict) => VERDICTS.find((verdict) => verdict.id === id)!;

export type DraftTab = "look" | "supported" | "all";

export const inTab = (claim: DraftClaim, tab: DraftTab): boolean =>
  tab === "all" || (claim.verdict === "supported") === (tab === "supported");

export interface ClaimGroup {
  key: string;
  title: string;
  about: string;
  claims: DraftClaim[];
}

/** The claims of a tab: by verdict, or by section when they are shown as they stand in the draft. */
export function claimGroups(claims: DraftClaim[], tab: DraftTab): ClaimGroup[] {
  const shown = claims.filter((claim) => inTab(claim, tab));
  if (tab !== "all") {
    return VERDICTS.map(({ id, title, about }) => ({
      key: id,
      title,
      about,
      claims: shown.filter((claim) => claim.verdict === id),
    })).filter((group) => group.claims.length);
  }
  const groups: ClaimGroup[] = [];
  for (const claim of shown) {
    const last = groups.at(-1);
    if (last && last.title === claim.section) last.claims.push(claim);
    else groups.push({ key: String(claim.number), title: claim.section, about: "", claims: [claim] });
  }
  return groups;
}

/** What to say above a quote, when the group it stands in does not say it already. */
export function evidenceLabel(claim: DraftClaim, evidence: ClaimEvidence): string {
  if (claim.cites.length && !evidence.cited) {
    return evidence.stance === "supports" ? "Backs it, but you don’t cite it here" : "Differs, and you don’t cite it here";
  }
  return claim.verdict === "differs" && evidence.stance === "supports" ? "Backs it" : "";
}

/** The cited works that nothing could be looked up in, each once, in the order of the draft. */
export function missingWorks(claims: DraftClaim[]): string[] {
  const labels = claims.flatMap((claim) => claim.cites.filter((c) => c.unread === "not_in_library").map((c) => c.label));
  return [...new Set(labels)];
}

/** How the reader's draft cites: "\cite{key}" in LaTeX, words anywhere else. */
export const isLatex = (text: string): boolean => /\\(?:[a-z]*cite[a-z]*\*?[[{]|begin\{document\})/i.test(text);
