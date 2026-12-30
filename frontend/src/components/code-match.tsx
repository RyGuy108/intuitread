"use client";

import type { CodeMatch, Repository } from "@/lib/api";

import { ChevronDown } from "./icons";

/** Code that shares words with the paper: which words, and the lines themselves. */
export function CodeMatchItem({ match, showRepository = false }: { match: CodeMatch; showRepository?: boolean }) {
  return (
    <li className="codeMatch">
      <details>
        <summary>
          <code className="codeName">{match.name}</code>
          <span className="codeWhere">
            {showRepository && `${match.repository}, `}
            {match.path}, line {match.line}
          </span>
          <span className="codeShared">In common: {match.shared.join(", ")}</span>
          <ChevronDown className="foldChevron" />
        </summary>
        <pre className="codeSnippet" tabIndex={0} aria-label={`Code of ${match.name}`}>
          {match.snippet}
          {match.cut && "\n…"}
        </pre>
        <a href={match.address} target="_blank" rel="noopener noreferrer">
          Open on {match.url.includes("//gitlab.com/") ? "GitLab" : "GitHub"}
        </a>
      </details>
    </li>
  );
}

/** What a repository is, in its own words, and what it is written in. */
export function RepositoryFacts({ code }: { code: NonNullable<Repository["code"]> }) {
  return (
    <>
      {code.about && <p className="repositoryAbout">{code.about}</p>}
      <span className="recordByline">
        <span>{code.languages.map((language) => language.name).join(", ")}</span>
        <span>
          {code.files.toLocaleString()} code {code.files === 1 ? "file" : "files"}
        </span>
        <span>{code.license ? `${code.license} license` : "No license recognized"}</span>
      </span>
      {code.partial && <p className="hint">Very large, so some of its tests and examples were left out.</p>}
    </>
  );
}
