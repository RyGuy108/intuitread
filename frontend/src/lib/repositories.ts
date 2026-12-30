import type { Repository } from "./api";

/** The repositories to read first: the authors' own and those the reader added. Of a paper that
 * names one repository only, and not in its references, that one. */
export function mainRepositories(repositories: Repository[]): Repository[] {
  const own = repositories.filter(({ role }) => role === "own" || role === "added");
  if (own.length) return own;
  const mentioned = repositories.filter(({ role }) => role === "mentioned");
  return mentioned.length === 1 ? mentioned : [];
}

/** Reads one after another. One that fails does not stop the rest; says what went wrong with it. */
export async function readEach(repositories: Repository[], read: (repository: Repository) => Promise<void>): Promise<string[]> {
  const failed: string[] = [];
  for (const repository of repositories) {
    try {
      await read(repository);
    } catch (caught) {
      failed.push(`${repository.name}: ${(caught as Error).message}`);
    }
  }
  return failed;
}
