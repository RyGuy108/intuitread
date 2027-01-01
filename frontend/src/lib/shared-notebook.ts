/** What someone with a link to one notebook can ask the server. The link is all they have: nothing
 * here sends the cookie of an account, and nothing else of the app is asked for. */
import type { JSONContent } from "@tiptap/core";

import { api, ApiError, refusal } from "./api";
import type { CitedWork } from "./notebook-citations";
import type { CommentPlace, NotebookComment } from "./notebook-comments";

export interface SharedNotebook {
  title: string;
  numbered: boolean;
  content: JSONContent;
  /** What is cited, as in `workKey`. */
  works: Record<string, Omit<CitedWork, "id" | "created_at">>;
  comments: NotebookComment[];
  expires_at: string;
}

async function ask(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  const response = await fetch(`${api}/shared-notebook${path}`, {
    ...init,
    credentials: "omit",
    headers: { "X-Share-Token": token, ...(init.body ? { "Content-Type": "application/json" } : {}) },
  }).catch(() => {
    throw new ApiError("Can’t reach IntuitRead right now. Check your connection, or try again in a moment.", 0);
  });
  if (response.ok) return response;
  const { detail } = (await response.json().catch(() => ({}))) as { detail?: string | Array<{ msg: string }> };
  throw new ApiError(typeof detail === "string" ? detail : detail?.[0] ? refusal(detail[0]) : "Something went wrong. Try again in a moment.", response.status);
}

export const readShared = async (token: string): Promise<SharedNotebook> => {
  const found = (await (await ask(token, "")).json()) as SharedNotebook;
  return { ...found, comments: found.comments.map((each) => ({ ...each, resolved_at: null })) };
};
export const sharedPicture = async (token: string, imageId: string): Promise<Blob> => (await ask(token, `/pictures/${imageId}`)).blob();
export const commentOnShared = async (token: string, comment: { name: string; body: string; place?: CommentPlace; thread_id?: string }): Promise<NotebookComment> => ({
  ...((await (await ask(token, "/comments", { method: "POST", body: JSON.stringify(comment) })).json()) as NotebookComment),
  resolved_at: null,
});
