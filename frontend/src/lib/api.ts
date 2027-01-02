import { forgetEarly, takeEarly } from "./early";
import { readLines } from "./ndjson";
import type { CommentPlace, NotebookComment } from "./notebook-comments";
import { announceSaved } from "./windows";

const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";
export const api = `${apiBaseUrl}/api/v1`;

export type Level = "high_school" | "undergrad" | "grad" | "expert";
export type ExplainTarget = "selection" | "paragraph" | "snip" | "paper";

// Named by experience, not by who the reader is. The values are saved, so they keep their first names.
export const LEVELS: Array<{ value: Level; label: string }> = [
  { value: "high_school", label: "Novice" },
  { value: "undergrad", label: "Intermediate" },
  { value: "grad", label: "Advanced" },
  { value: "expert", label: "Expert" },
];

export interface AIStatus {
  /** "anthropic", "chatgpt" (a plan), "openai" (a key), "demo", or "custom" for the reader's own model. */
  provider: string;
  model: string | null;
  /** With Claude or ChatGPT: the effort, and the model and effort behind "Think harder". */
  effort?: EffortLevel | null;
  strong_model?: string | null;
  hard_effort?: EffortLevel | null;
  /** The ways to spend less that are switched on. */
  savings?: string[];
  /** Whether a review can be left to run overnight. */
  can_wait?: boolean;
  /** Which API key pays now, when several are saved. */
  paid_by?: string | null;
  pages_read: number | null;
  pages_total: number | null;
}

/** Where a model runs, and so where paper text goes. */
export type ModelLocation = "computer" | "network" | "internet";

export interface ModelServer {
  address: string;
  model?: string;
  /** Left out, the saved key is kept; "" removes it. */
  api_key?: string;
  context_tokens?: number;
}

export interface ModelFound {
  server: "ollama" | "openai";
  model: string;
  models: string[];
  context_used: number;
  vision: boolean | null;
  location: ModelLocation;
}

export interface ModelCheck extends ModelFound {
  trials: Array<{ name: string; passed: boolean; detail: string }>;
  seconds: number;
}

/** ChatGPT is there twice: paid for by the reader's ChatGPT plan ("chatgpt") or by an API key ("openai"). */
export type HostedProvider = "anthropic" | "chatgpt" | "openai";
export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max";
/** "recommended" is the level IntuitRead picks for each task. */
export type Effort = "recommended" | EffortLevel;

export interface HostedTuning {
  /** Everything about one paper: the Guide, explanations and answers. */
  reader_model: string;
  /** The hardest work: which tasks depends on the savings that are on. */
  strong_model: string;
  effort: Effort;
}

export interface HostedModel {
  id: string;
  name: string;
  note: string;
  /** US dollars per million tokens. */
  input_price: number | null;
  output_price: number | null;
}

/** A saved API key. The key itself never comes back from the server. */
export interface HostedKey {
  id: string;
  name: string;
  /** The one in .env, which can only be changed there. */
  env: boolean;
  pays: boolean;
  /** Why it could not pay when it was last tried. */
  problem: string | null;
}

/** What to change about the saved keys. Whatever is left out stays as it is. */
export interface KeyChange {
  api_key?: string;
  key_name?: string;
  /** A key's id, or "new" for `api_key`. */
  paying?: string;
  use_others?: boolean;
  remove_keys?: string[];
  rename_keys?: Record<string, string>;
}

/** Claude or ChatGPT, as it can be set in the app. */
export interface Hosted {
  provider: HostedProvider;
  label: string;
  key_from: "app" | "env" | "plan" | null;
  keys: HostedKey[];
  /** Whether the other keys take over when the one that pays is out of credit. Null until chosen. */
  use_others: boolean | null;
  models: HostedModel[];
  chosen: HostedTuning;
  recommended: HostedTuning;
  small_model: string;
}

/** The reader's ChatGPT plan. */
export interface Plan {
  /** False unless the app is open on the computer it runs on. */
  available: boolean;
  signed_in: boolean;
  /** The account signed in, or the last one. */
  email: string | null;
  /** Whether an account has been signed in before. */
  known: boolean;
  /** What came of the last sign-in or sign-out, when the reader should know. */
  notice: string | null;
}

/** A way to spend less on AI that can be switched on to see how it does. */
export interface Saving {
  id: string;
  number: number;
  title: string;
  change: string;
  try_it: string;
  watch_for: string;
  on: boolean;
}

export interface PaperPassage {
  page_number: number;
  text: string;
}

export interface ModelSettings {
  enabled: boolean;
  /** The reader's own model answers. */
  active: boolean;
  /** What answers when it does not: "anthropic", "chatgpt", "openai" or "demo". */
  default_provider: string;
  hosted: Hosted[];
  plan: Plan;
  own: {
    address: string;
    model: string;
    has_key: boolean;
    context_tokens: number | null;
    context_used: number;
    vision: boolean | null;
    location: ModelLocation;
  } | null;
  savings: Saving[];
}

export interface Person {
  id: string;
  name: string;
  email: string | null;
  /** False for someone who only signs in with Google. */
  has_password: boolean;
  /** The address of the Google account they can sign in with. */
  google: string | null;
}

/** Where someone is signed in. */
export interface OpenBrowser {
  name: string;
  last_used: string;
  this_one: boolean;
}

export interface Account {
  /** Whether people have to sign in here. */
  on: boolean;
  user: Person | null;
  /** False when this copy never has accounts. */
  available: boolean;
  /** The next account made gets the papers and notes that are here already. */
  takes_over: boolean;
  /** The signed-in person can go back to having no account, and keep the library. */
  can_turn_off: boolean;
  /** Whether this is the person whose computer the app runs on, who sets its AI model. */
  owner: boolean;
  /** Nobody can make an account without an invitation. */
  invited_only: boolean;
  /** A link for a forgotten password can be emailed. */
  sends_mail: boolean;
  /** People can sign in with Google. */
  google: boolean;
  /** The site key of the check for bots that comes with making an account, where it is on. */
  bot_check?: string | null;
  /** Set when a code was sent to the address given; goes back with the code. */
  email_check?: string | null;
  /** How it went with Google, told once. */
  notice?: string | null;
}

/** What someone has used of the AI this month. */
/** Where the viewer's own credits went this month, most first. */
export interface UsageHistory {
  tasks: Array<{ task: string; credits: number }>;
  papers: Array<{ paper_id: string; title: string; credits: number }>;
  /** On no single paper, or on papers deleted since. */
  elsewhere: number;
  days: Array<{ day: string; credits: number }>;
  /** This month and those before it, by their first day. On a paid plan that is the day it began. */
  months: Array<{ month: string; credits: number }>;
  /** Calls whose model has no known price, left out of all this. */
  uncounted: number;
  plans: Array<{ label: string; papers: number; credits: number }>;
}

/** Credits, this month. */
export interface Usage {
  papers: number;
  used: number;
  /** Null on a hosted copy, where IntuitRead pays for the AI. */
  usd_per_credit: number | null;
  /** Null where nothing is limited, and so are the rest. */
  plan: string | null;
  papers_included: number | null;
  /** The plan's credits in a month. */
  included: number | null;
  /** The viewer's own, on top of the plan's. */
  extra: number;
  left: number | null;
  renews_at: string | null;
  /** Whether the plan is the free month of Pro, which ends at `renews_at`. */
  trial: boolean;
  /** How many share the papers included: more than one in a team on a plan of its own. */
  people: number;
  /** Whether the team has API keys of its own, which pay once the plan is used up. */
  team_keys: boolean;
}

export type TeamRole = "owner" | "member";
export type TeamAccess = "edit" | "view";

/** An API key of a team. The key itself never comes back from the server. */
export interface TeamKey {
  id: string;
  name: string;
  added_by: string;
  /** In dollars. */
  spent_this_month: number;
  problem: string | null;
}
export interface TeamKeys {
  /** "plan": the team isn't on the Team plan. "off": this copy of IntuitRead has none. */
  available: "yes" | "plan" | "off";
  provider: "anthropic" | "openai" | null;
  keys: TeamKey[];
}

export interface TeamMember {
  user_id: string;
  name: string;
  email: string | null;
  role: TeamRole;
  /** Whether they use AI on the team's plan. Null where the team shares none. */
  uses_ai: boolean | null;
  /** New papers the AI took on for them this month. Null for those who don't own the team. */
  papers_this_month: number | null;
}

export interface TeamFolder {
  id: string;
  team_id: string;
  name: string;
  /** What members may do, and those for whom it is otherwise. */
  access: TeamAccess;
  people: Record<string, TeamAccess>;
  papers: number;
  can_edit: boolean;
  can_manage: boolean;
}

export interface Team {
  id: string;
  name: string;
  role: TeamRole;
  members: TeamMember[];
  folders: TeamFolder[];
  /** Empty for those who don't own the team. */
  invites: Array<{ id: string; email: string; expires_at: string }>;
  /** Whether the team keeps a copy of the viewer's shared notes when they leave. */
  leaves_notes: boolean;
}

/** Whom an invitation is for. */
export interface Invitation {
  email: string;
  /** The team it leads into, if any. */
  team: string | null;
  has_account: boolean;
}

export interface TeamPaper {
  id: string;
  folder_id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  abstract: string | null;
  doi: string | null;
  arxiv_id: string | null;
  source_url: string | null;
  published_url: string | null;
  volume: string | null;
  issue: string | null;
  page_range: string | null;
  publisher: string | null;
  entry_type: string | null;
  cite_key: string | null;
  details_source: string | null;
  page_count: number;
  created_at: string;
  added_by_name: string;
  /** Members can read it without a PDF of their own. */
  has_pdf: boolean;
  /** The viewer's own copy, once they have one. */
  paper_id: string | null;
  /** Why it matters to the team. */
  why: string;
  notes: number;
  /** Who shared them. */
  notes_by: string[];
}

export type SharedKind = "highlight" | "margin_note" | "summary" | "answer";

interface NoteReply {
  id: string;
  name: string;
  mine: boolean;
  text: string;
  created_at: string;
}

/** A note one member lets the rest of the team see. */
export interface SharedNote {
  id: string;
  kind: SharedKind;
  note_id: string;
  user_id: string;
  name: string;
  mine: boolean;
  can_remove: boolean;
  /** A copy that its writer left with the team on leaving. */
  kept: boolean;
  created_at: string;
  text: string;
  page_number: number | null;
  quote: string | null;
  /** Empty, and no y, when it was made on another PDF of the paper. */
  rects: Rect[];
  y: number | null;
  question: string | null;
  replies: NoteReply[];
}

/** What a team has on a paper. */
export interface PaperInTeam {
  team_paper: TeamPaper;
  team_name: string;
  folder_name: string;
  can_edit: boolean;
  notes: SharedNote[];
}

/** A key that lets another program, such as Claude Desktop, use the library. */
export interface AccessKey {
  id: string;
  name: string;
  /** Its last characters, to tell keys apart. */
  ending: string;
  created_at: string;
  last_used_at: string | null;
}

export interface Folder {
  id: string;
  name: string;
  parent_id: string | null;
  /** What its papers are read for. Null: go by the name. Empty: no topic. */
  topic: string | null;
  /** The team that a workspace is for. Null for one's own. */
  team_id: string | null;
  created_at: string;
}

/** What the reader is researching when they read a paper. One of the two can be empty. */
export interface ResearchTopic {
  /** From the paper's folder. */
  topic: string;
  /** Why they saved the paper. */
  why: string;
}

/** A repository, dataset or model that goes with a paper. */
export interface PaperResource {
  url: string;
  name: string;
  kind: "code" | "dataset" | "model" | "other";
  site: string;
  /** "own" when the paper seems to call it its authors'; "cited" when it is only in the references. */
  role: "own" | "mentioned" | "cited" | "added";
  page_number: number | null;
  /** The paper's sentence with the link, or "". */
  quote: string;
}

/** A repository a paper links to, and what was read of it. */
export interface Repository {
  url: string;
  name: string;
  site: string;
  role: PaperResource["role"];
  /** Null until its code is read. */
  code: {
    commit: string;
    read_at: string;
    /** The start of its README, or "". */
    about: string;
    license: string;
    languages: Array<{ name: string; lines: number }>;
    files: number;
    /** So large that some of its code was left out. */
    partial: boolean;
  } | null;
}

/** A function, class or script that shares words with the paper. */
export interface CodeMatch {
  url: string;
  repository: string;
  path: string;
  name: string;
  line: number;
  end_line: number;
  /** The words of the paper it has too, those in its name first. */
  shared: string[];
  snippet: string;
  /** The snippet is only its start. */
  cut: boolean;
  /** The same lines on the repository's own site. */
  address: string;
}

/** A section of a paper and the code that may belong to it. */
export interface CodePlace {
  title: string;
  page: number;
  matches: CodeMatch[];
}

/** The repositories of one of several papers. */
export interface PaperCode {
  paper_id: string;
  title: string;
  repositories: Repository[];
}

/** A paper that a saved website links to. `link` is what adds it to the library. */
export interface LinkedPaper {
  label: string;
  link: string;
  arxiv_id: string | null;
  doi: string | null;
}

/** A website kept in a folder, beside the papers on the topic. */
export interface WebLink {
  id: string;
  url: string;
  /** The page's own title, or the reader's. Null until the page has been read. */
  title: string | null;
  site: string | null;
  description: string;
  note: string;
  papers: LinkedPaper[];
  /** "pending" until the page is read for its title and papers. */
  status: "pending" | "read" | "failed";
  folder_id: string | null;
  created_at: string;
}

/** A highlight or a margin note, as it is listed beside a notebook. */
/** A note set aside for a notebook. */
export interface NotebookPin {
  notebook_id: string;
  note_id: string;
}

export interface ReaderNote {
  id: string;
  kind: "highlight" | "margin";
  paper_id: string;
  page_number: number;
  /** The highlighted words; "" for a margin note. */
  quote: string;
  /** What the reader wrote, as Markdown; "" for a highlight without a note. */
  text: string;
  color: HighlightColor | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

/** What a paper says on one question of an evidence table. */
export interface EvidenceCell {
  /** "not_found": the quote of its answer is not in the paper, so neither is given. */
  state: "found" | "not_reported" | "not_found" | "failed";
  answer: string;
  quote: string | null;
  page_number: number | null;
  page_end: number | null;
}

export interface NotebookSummary {
  id: string;
  title: string;
  folder_id: string | null;
  /** Show the folder's research question above the writing. */
  pin_question: boolean;
  /** Its figures, tables and equations have numbers. */
  numbered: boolean;
  excerpt: string;
  words: number;
  /** Goes up with every save of the writing. */
  revision: number;
  created_at: string;
  updated_at: string;
}

/** A notebook with its writing, a document as the editor keeps it. */
export interface Notebook extends NotebookSummary {
  content: Record<string, unknown>;
}

/** Whether a paper or an outside source was retracted, as OpenAlex records it. */
export interface Retraction {
  paper_id: string | null;
  source_id: string | null;
  /** Null when it could not be checked, which never means that it is fine. */
  retracted: boolean | null;
  checked_at: string | null;
  /** False without a DOI or an arXiv ID to look it up by. */
  can_check: boolean;
}

/** The writing of a notebook as it was at one time. */
export interface NotebookVersion {
  id: string;
  /** Empty when the writer gave it none. */
  name: string;
  words: number;
  written_at: string;
}

export interface NotebookShare {
  available: boolean;
  /** Null while there is no link that works. */
  expires_at: string | null;
  /** Only when it was just made. */
  link: string | null;
}

/** A deleted notebook, which can be recovered until `ends_at`. */
export interface TrashedNotebook extends NotebookSummary {
  deleted_at: string;
  ends_at: string;
}

/** A place in a notebook where something from a paper is used. */
/** Part of another notebook, as it stands there. */
export interface NotebookPassage {
  notebook_id: string;
  notebook_title: string;
  /** Which of that notebook's blocks it is in, counted from 0. */
  at: number;
  text: string;
  /** The editor's nodes, with their citations. */
  content: Array<Record<string, unknown>>;
}

/** What can be linked to. */
export interface NotebookPlace {
  notebook_id: string;
  title: string;
  /** It is in the trash. What links to it says so. */
  deleted: boolean;
  /** In the order they are read, the empty ones too. The anchor is what links know a heading by. */
  headings: Array<{ text: string; level: number; anchor: string | null }>;
}

/** A sentence in another notebook that links to this one. */
export interface LinkedFrom {
  notebook_id: string;
  notebook_title: string;
  at: number;
  /** The block of that notebook it is in, counted from 0. */
  block: number;
  sentence: string;
}

export interface NotebookUse {
  notebook_id: string;
  notebook_title: string;
  /** Which of the notebook's passages, figures and citations it is, counted from 0. */
  at: number;
  /** The highlight or margin note it came from. Null for words sent straight from the PDF. */
  note_id: string | null;
  page: number | null;
  quote: string;
  label: string;
  /** The sentence the reader wrote there; "" where the passage stands by itself. */
  sentence: string;
}

/** What AI was asked to do of one kind, how often and when. */
export interface AIUse {
  /** As `taskName` names it. */
  task: string;
  times: number;
  models: string[];
  first: string;
  last: string;
}

/** What AI was used for around a notebook. */
export interface NotebookAIUse {
  /** On the papers that the notebook cites. */
  papers: AIUse[];
  /** Not on any one paper, since the notebook was started. */
  elsewhere: AIUse[];
  /** Asked beside the notebook, in the conversation that is kept. */
  questions: number;
  first_question: string | null;
  last_question: string | null;
}

/** A picture of the reader's own, kept to use in notebooks. */
export interface OwnFigure {
  id: string;
  caption: string;
  folder_id: string | null;
  created_at: string;
}

/** A work cited in a notebook that is not in the library. */
export interface OutsideSource {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  doi: string | null;
  arxiv_id: string | null;
  source_url: string | null;
  published_url: string | null;
  volume: string | null;
  issue: string | null;
  page_range: string | null;
  publisher: string | null;
  entry_type: string | null;
  cite_key: string | null;
  details_source: string | null;
  created_at: string;
}

export type OutsideSourcePatch = DetailsPatch & { source_url?: string | null };

export interface PaperSummary {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  arxiv_id: string | null;
  doi: string | null;
  source_url: string | null;
  folder_id: string | null;
  page_count: number;
  reading_status: ReadingStatus;
  last_opened_at: string | null;
  last_page: number | null;
  /** Why the reader saved it, in their words, or "". */
  saved_note: string;
  created_at: string;
  updated_at: string;
}

export type ReadingStatus = "not_started" | "in_progress" | "read";

export const READING_STATUS: Record<ReadingStatus, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  read: "Read",
};

export interface Paper extends PaperSummary {
  abstract: string | null;
  /** The paper's page in its published proceedings, cited when there is no DOI. */
  published_url: string | null;
  summary: string;
  volume: string | null;
  issue: string | null;
  /** The paper's pages in its journal or proceedings, e.g. "770-778". */
  page_range: string | null;
  publisher: string | null;
  /** The kind of work as citation styles name it, e.g. "article-journal". */
  entry_type: string | null;
  /** The reader's own BibTeX key; empty means the automatic one. */
  cite_key: string | null;
  /** Where the details came from: "crossref", "arxiv", "pdf", "manual"... */
  details_source: string | null;
}

/** One copy of a paper the library has more than once, with how much work is in it. */
export interface DuplicateCopy {
  paper: PaperSummary;
  highlights: number;
  margin_notes: number;
  messages: number;
  has_summary: boolean;
}

/** Copies of one paper; the one with the most work in it is first. */
export interface DuplicateGroup {
  copies: DuplicateCopy[];
}

/** What an upload or import gives back: the new paper, or the one the library already had. */
export type AddedPaper = Paper & {
  already_in_library: boolean;
  /** Its authors, year and venue are still being looked up. */
  details_pending: boolean;
};

export interface AddOptions {
  /** Add it even when the library has it already. */
  allow_duplicate?: boolean;
}

/** The bibliographic details a reader can correct. */
export type PaperDetails = Pick<
  Paper,
  "title" | "authors" | "year" | "venue" | "doi" | "arxiv_id" | "published_url" | "volume" | "issue" | "page_range" | "publisher" | "entry_type"
>;

/** What a reader corrects about a paper; what is left out stays. */
export type DetailsPatch = Partial<PaperDetails & Pick<Paper, "cite_key" | "details_source">>;

/** A record found by a lookup, not saved until the reader says so. */
export type FoundDetails = PaperDetails & { source: string | null };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type HighlightColor = "yellow" | "green" | "blue" | "pink";

export interface Highlight {
  id: string;
  paper_id: string;
  page_number: number;
  rects: Rect[];
  quote: string;
  note: string;
  color: HighlightColor;
  /** The reader's own words to find it by, such as "critiques". */
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface ZoteroCollection {
  key: string;
  name: string;
  item_count: number;
}

export interface ZoteroImportResult {
  folder_id: string;
  imported: PaperSummary[];
  skipped: { title: string; reason: string }[];
  /** Highlights and notes that came along, also for papers that were in the library before. */
  notes: number;
  noted_before: number;
  /** Boxes around figures and drawings by hand, which have no words. */
  left_out: number;
  notes_failed: string[];
}

/** Obsidian or Notion, where the reader's notes are kept up to date once it is connected. */
export interface Connection {
  app: "obsidian" | "notion";
  /** Whether it can be connected in this copy of IntuitRead, by this person. */
  available: boolean;
  connected: boolean;
  /** Of the vault or workspace. */
  name: string;
  /** The page in Notion. */
  url: string | null;
  notes: number;
  /** Changes that stayed out because the reader had changed the same part there. */
  left: number;
  /** Notes that the reader deleted there. */
  gone: number;
  problem: string | null;
  synced_at: string | null;
  syncing: boolean;
  /** Vaults found on this computer. */
  vaults: Array<{ name: string; path: string }>;
  /** The folder of another vault can be typed. */
  any_folder: boolean;
}

export interface MarginNote {
  id: string;
  paper_id: string;
  page_number: number;
  y: number;
  text: string;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface Citation {
  quote: string;
  page_number: number;
  /** The page the quote ends on, when it runs over a page break. */
  page_end?: number | null;
}

/** A term or idea explained by the Guide. */
export interface Term {
  term: string;
  meaning: string;
  /** A small concrete case that shows it. */
  example?: string;
  /** Where the paper relies on it. */
  in_paper?: string;
}

/** A term taught step by step, once the short explanation was not enough. */
export interface Lesson {
  term: string;
  level: Level;
  simpler: boolean;
  explanation: string;
  /** More basic ideas it leans on. */
  builds_on: Array<{ term: string; meaning: string }>;
  created_at: string;
}

export interface Explanation {
  explanation: string;
  key_terms: Term[];
  citations: Citation[];
  unverified_quotes: number;
  provider: string;
  level: Level;
  /** The request and answer as saved in the chat, when save_to_chat was set. */
  messages: ChatMessage[];
}

/** One thing the AI did in the library, in the app's words. */
export interface ChangeDone {
  text: string;
  /** The papers and websites it concerns. */
  titles: string[];
  folder_id: string | null;
  map_id: string | null;
}

/** One change proposed in a folder's chat, to tick or not. */
export interface ProposedStep {
  id: string;
  text: string;
  /** The steps without which it can't be made, such as the one that makes its folder. */
  needs: string[];
  /** What it moves or marks, each to tick by itself. Empty when the step is one thing. */
  items: Array<{ id: string; title: string; /** The folder it is in now, or "" for the one asked about. */ where: string }>;
}

/** How a folder could be organized. Nothing has changed: that takes `applyChanges`. */
export interface Proposal {
  steps: ProposedStep[];
  /** Part of the answer was of no use: it named something that is not there, for example. */
  left_out: boolean;
  dismissed: boolean;
}

/** What was changed in the library from a chat. */
export interface ChangesMade {
  done: ChangeDone[];
  /** What could not be done, and why. */
  problems: string[];
  can_undo: boolean;
  undone: boolean;
  /** What undoing left alone, because the reader has used it since. */
  kept?: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  /** "explain" for an Explain request and its answer, "chat" for a typed question, "cite" for a
   * Cite search and the sentences it found. */
  kind: "chat" | "explain" | "cite";
  content: string;
  citations: Citation[];
  extra: {
    label?: string;
    page_number?: number | null;
    source?: string;
    image?: boolean;
    level?: Level;
    unverified_quotes?: number;
    /** Cite answers: whether any sentence in the paper answers the question. */
    found?: boolean;
    /** Questions: outside papers and knowledge were allowed for this one. */
    outside?: boolean;
    /** Answered by the strongest model. */
    hard?: boolean;
    /** Explain requests: the reader's own question about the region, if they asked one. */
    question?: string | null;
    /** Questions: the passage the question was about. */
    focus?: string;
    /** Questions: names of the documents attached to it. */
    attachments?: string[];
    changes?: ChangesMade;
    /** When this answer was first given, if it is a saved one shown again. */
    reused_from?: string;
    /** The model that wrote it, when the one that was chosen declined. */
    stand_in?: string;
  };
  created_at: string;
}

export type SummarySection = "topic" | "problem" | "method" | "results" | "limitations";

export interface CitedPoint {
  section: SummarySection;
  text: string;
  citations: Citation[];
}

/** How something in the reader's own summary stands against the paper. */
export interface Memory {
  markdown: string;
  notes: string;
  /** IntuitRead's own reading notes on the paper, written once something is asked about it. */
  reading_notes: string;
}

/** What is being worked out for a paper now. */
export interface Prep {
  /** What is being written, and how far it has got. */
  writing: Partial<Record<"guide" | "summary", "reading" | "writing" | "checking">>;
  /** The paper's authors, year and venue are still being looked up. */
  details_pending: boolean;
}

export interface Backlink {
  source_paper_id: string;
  source_paper_title: string;
  kind: "summary" | "highlight" | "margin_note";
  note_id: string | null;
  page_number: number | null;
  excerpt: string;
}

/** A paper the AI recommended, as a real record (Semantic Scholar, OpenAlex or arXiv) describes it. */
export interface CheckedPaper {
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  abstract: string | null;
  arxiv_id: string | null;
  doi: string | null;
  url: string | null;
  source: "semantic_scholar" | "openalex" | "arxiv" | "library" | string;
  reason: string;
  /** What to import to add it; null when there is no open copy to fetch. */
  link: string | null;
  /** Set when the paper is already in the library. */
  library_paper_id: string | null;
  /** The journal withdrew it. */
  retracted?: boolean;
  /** Useful background, as opposed to a paper to read first (the Guide). */
  optional?: boolean;
}

export interface Prerequisites {
  level: Level;
  overview: string;
  concepts: Term[];
  papers: CheckedPaper[];
  /** Titles the AI suggested that no source had a record of, so they were left out. */
  not_found: string[];
  /** Titles that could not be checked because the lookup services were unreachable. */
  unchecked: string[];
  /** What the reader was researching when it was written, for its points on that topic. */
  topic?: ResearchTopic | null;
  /** The places to read closely for that topic. */
  topic_points?: CitedPoint[];
  /** Written by the cheaper model for first drafts, so a deeper version can be asked for. */
  first_draft?: boolean;
  /** Written by the reader's own assistant, through the MCP server. */
  by_assistant?: boolean;
  created_at: string;
}

/** How far the searches in one service are. */
export interface ServiceProgress {
  state: "searching" | "done" | "failed" | string;
  /** The search it is running now. */
  query: string;
  /** Results returned so far. */
  found: number;
}

/** The literature review, folder or notebook a chat is about, as its place in the API. */
export type ListPath = `reviews/${string}` | `folders/${string}` | `notebooks/${string}`;

/** Something of another paper that the reader is shown and can open there. */
export interface PassageSource {
  paper_id: string;
  quote: string;
  page_number: number | null;
  /** The last page, for a sentence that runs over a page break. */
  page_end: number | null;
  /** Whose words these are: the paper's, or the reader's own. */
  kind: Passage["kind"];
  /** What the reader noted on a highlight. */
  note: string;
}

export interface ConnectedPassage extends PassageSource {
  title: string;
  authors: string[];
  year: number | null;
}

/** Passages of the papers with the same words. `searched` is how many papers there are. */
export interface Nearby {
  searched: number;
  passages: ConnectedPassage[];
}

/** Notes that teammates have shared on a work. */
export interface TeamNotesOn {
  team_paper_id: string;
  folder_id: string;
  team_name: string;
  names: string[];
  notes: number;
}

/** What the library knows of a work that a paper cites. */
export interface KnownReference {
  paper_id: string | null;
  reading_status: ReadingStatus | null;
  saved_note: string;
  /** How many of the other papers in the library cite it. */
  cited_by: number;
  team_notes: TeamNotesOn[];
}

/** A work that papers cite. */
export interface WantedWork {
  title: string;
  /** As short as a citation: "Bahdanau et al." */
  byline: string;
  year: number | null;
  /** The entry as one of the papers prints it. */
  reference: string;
  /** Ids of the papers that cite it. */
  cited_by: string[];
}

/** A sentence that cites a work, and the sentences of that work closest to it. */
export interface CitedPassage {
  claim: string;
  title: string;
  reference: string;
  /** Null when the library doesn't have it. */
  paper: { id: string; title: string; authors: string[]; year: number | null; has_text: boolean } | null;
  passages: Array<{ passage: ConnectedPassage; cites: WantedWork[] }>;
  /** How the paper begins, when no sentence is close. */
  opening: string;
}

export interface OftenCited {
  papers: number;
  /** Papers whose reference list could be read. */
  with_references: number;
  total: number;
  works: WantedWork[];
}

/** A message in the chat of a literature review, a folder or the library. */
export interface ListMessage {
  id: string;
  role: "user" | "assistant";
  /** Markdown, where a paper of the list is a link to "paper:<its id>". */
  content: string;
  /** Sentences checked to be in that listed paper's abstract (or first page, without one). In a
   * folder's chat, what the answer's links to "cite:<n>" lead to, from 0. */
  quotes: PassageSource[];
  /** Papers suggested from outside the list, each found in a paper database. */
  papers: CheckedPaper[];
  extra: {
    stand_in?: string;
    not_found?: string[];
    unchecked?: string[];
    /** The searches run to answer it, and the services that did not answer them. */
    searched?: string[];
    search_failed?: string[];
    /** Papers of a folder whose PDF holds no text, so that the answer leaves them out. */
    unread?: string[];
    proposal?: Proposal;
    changes?: ChangesMade;
  };
  created_at: string;
}

export type ReviewDepth = "quick" | "thorough";
export type ReviewDecision = "keep" | "skip" | null;

/** A paper a literature review found, with the AI's rating and the reader's own call. */
export interface ReviewPaper {
  id: string;
  title: string;
  authors: string[];
  year: number | null;
  venue: string | null;
  abstract: string | null;
  doi: string | null;
  arxiv_id: string | null;
  url: string | null;
  citation_count: number | null;
  /** The journal withdrew it. */
  retracted: boolean;
  sources: string[];
  /** "citations" when it was found by following the best papers' references and citing papers. */
  found_by: "search" | "citations" | string;
  /** 0-10 against the question; null when it could not be rated. */
  score: number | null;
  /** False while the rating is only the quick first one, by a smaller model. */
  checked: boolean;
  reason: string;
  /** A sentence from the abstract, checked to be there word for word. */
  quote: string;
  theme: string;
  decision: ReviewDecision;
  link: string | null;
  library_paper_id: string | null;
  team_notes: TeamNotesOn[];
}

export interface ReviewSummary {
  id: string;
  question: string;
  year_from: number | null;
  year_to: number | null;
  depth: ReviewDepth;
  status: "running" | "done" | "failed";
  error: string | null;
  /** Left to run when Claude has room, at half the price. */
  overnight?: boolean;
  stage: "planning" | "searching" | "screening" | "citations" | "themes" | "done" | string;
  relevant: number;
  related: number;
  kept: number;
  /** What it is for: it is listed in this folder's workspace. */
  folder_id: string | null;
  created_at: string;
}

export interface Review extends ReviewSummary {
  queries: string[];
  criteria: string[];
  stats: {
    sources?: Record<string, number>;
    failed?: string[];
    problems?: Record<string, string>;
    per_query?: number[];
    found?: number;
    unique?: number;
    screening?: number;
    screened?: number;
    from_citations?: number;
    unrated?: number;
    not_screened?: number;
    /** Only while it runs: what each service is doing, and how many abstracts are read. */
    services?: Record<string, ServiceProgress>;
    read?: number;
    to_read?: number;
    /** The strongest papers, rated a second time by the best model. */
    rechecked?: number;
    to_recheck?: number;
    /** Why the AI stopped early, once the reader's credits ran out. */
    stopped?: string;
    /** Rated by the reader's own assistant, through the MCP server. */
    by_assistant?: boolean;
  };
  themes: Array<{ name: string; summary: string }>;
  papers: ReviewPaper[];
}

/** What the team says about a paper; "split" while members disagree. */
type Verdict = "keep" | "skip" | "split";

export interface TeamReviewPaper extends ReviewPaper {
  /** Everyone's calls; `decision` is the viewer's own. */
  calls: Array<{ user_id: string; name: string; decision: "keep" | "skip" }>;
  verdict: Verdict | null;
  /** Who is to screen it, once the work is split. */
  assigned: string[];
  team_paper_id: string | null;
}

/** A literature review that a team screens together. */
export interface TeamReview extends Omit<Review, "papers"> {
  folder_id: string;
  folder_name: string;
  team_name: string;
  shared_by_name: string;
  can_edit: boolean;
  can_delete: boolean;
  screeners: Array<{ user_id: string; name: string; done: number; total: number }>;
  papers: TeamReviewPaper[];
}

/** The reviews in a team folder. */
export interface SharedLists {
  reviews: Array<{ id: string; question: string; papers: number; kept: number; left_for_me: number; shared_by_name: string; created_at: string }>;
}

export interface ReviewRequest {
  question: string;
  year_from: number | null;
  year_to: number | null;
  depth: ReviewDepth;
  queries: string[];
  criteria: string[];
  overnight?: boolean;
  folder_id?: string | null;
}

/** What became of a claim in the reader's draft. */
export type DraftVerdict = "differs" | "not_found" | "uncited" | "no_source" | "unchecked" | "supported";

/** A work the draft cites, as the draft names it. */
export interface DraftCite {
  label: string;
  /** Null when it is not in the library. */
  paper_id: string | null;
  title: string;
  /** Why it could not be looked into. */
  unread: "not_in_library" | "no_text" | null;
}

export interface ClaimEvidence {
  stance: "supports" | "differs";
  /** Whether the claim cites this paper. */
  cited: boolean;
  /** Null once the paper has been deleted. */
  paper_id: string | null;
  title: string;
  authors: string[];
  year: number | null;
  quote: string;
  page_number: number;
  page_end: number | null;
}

export interface DraftClaim {
  /** Its place in the draft, by sentences. */
  number: number;
  text: string;
  section: string;
  verdict: DraftVerdict;
  /** The AI failed on it. */
  failed: boolean;
  note: string;
  cites: DraftCite[];
  evidence: ClaimEvidence[];
}

export interface DraftCheckRequest {
  title: string;
  text: string;
  /** Where to look for sources. Null: the whole library. */
  folder_id: string | null;
}

export interface DraftCheckSummary {
  id: string;
  title: string;
  folder_id: string | null;
  status: "running" | "done" | "failed";
  error: string | null;
  counts: Partial<Record<DraftVerdict, number>>;
  created_at: string;
}

export interface SkippedSentence {
  number: number;
  text: string;
  /** Null when the AI gave no reason. */
  why: "own" | "opinion" | "known" | "names" | null;
}

export interface DraftCheck extends DraftCheckSummary {
  text: string;
  /** Those checked so far, while it runs. */
  claims: DraftClaim[];
  stats: {
    stage?: "reading" | "claims" | "checking";
    checked?: number;
    to_check?: number;
    sentences?: number;
    /** Papers with text to look in. */
    papers?: number;
    /** Copies of the draft itself in the library, left out. */
    own?: string[];
    /** The draft cites numbers, but has no reference list to look them up in. */
    list_missing?: boolean;
    left_out?: number;
    /** The sentences that were not checked, and why. Missing from checks made before this was kept. */
    skipped?: SkippedSentence[];
    failed?: number;
    /** Why the AI stopped early, once the reader's credits ran out. */
    stopped?: string;
  };
}

export interface Attachment {
  name: string;
  text: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** What the server says to a request from someone who is not signed in. */
const SIGN_IN_FIRST = "Sign in to use IntuitRead.";
let onSignedOut = () => {};
/** Calls back when the server no longer knows who this is. */
export function whenSignedOut(callback: () => void) {
  onSignedOut = callback;
}

let onAsked = () => {};
/** Calls back when the server is asked to do something, which may be work for the AI. */
export function whenAsked(callback: () => void) {
  onAsked = callback;
}

interface Refused {
  type?: string;
  msg: string;
  ctx?: { max_length?: number; min_length?: number };
}

/** Why the server refused what was typed, in words that say what to do. */
export function refusal({ type, msg, ctx }: Refused): string {
  if ((type === "string_too_long" || type === "too_long") && ctx?.max_length)
    return `This text is too long. Shorten it to ${ctx.max_length.toLocaleString("en-US")} characters or fewer.`;
  if ((type === "string_too_short" || type === "too_short") && ctx?.min_length)
    return ctx.min_length === 1 ? "Fill in every field. One is empty or only has spaces." : `This text is too short. Write at least ${ctx.min_length} characters.`;
  return msg;
}

/** Send a request, turning a failure into an ApiError the reader can act on. */
async function send(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData)) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    if (init.method) forgetEarly();
    if (init.method === "POST") onAsked();
    const early = init.method || init.signal ? null : await takeEarly(path);
    response = early ?? (await fetch(`${api}${path}`, { ...init, headers, credentials: "include" }));
  } catch (caught) {
    if (init.signal?.aborted) throw caught;
    throw new ApiError("Can’t reach IntuitRead right now. Check your connection, or try again in a moment.", 0);
  }
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (typeof body.detail === "string") message = body.detail;
      else if (Array.isArray(body.detail) && body.detail[0]?.msg) message = refusal(body.detail[0] as Refused);
    } catch {
      // keep the generic message
    }
    if (response.status === 401 && message === SIGN_IN_FIRST) onSignedOut();
    throw new ApiError(message, response.status);
  }
  return response;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await send(path, init);
  if (init.method) announceSaved(path);
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface Passage {
  kind: "text" | "reference" | "highlight" | "note" | "summary";
  page_number: number | null;
  /** The passage in pieces; the hits are what was searched for. */
  parts: Array<{ text: string; hit: boolean }>;
  /** Whether it says what the term means, or what it is short for. */
  meaning: "definition" | "abbreviation" | null;
  /** The highlighted sentence, when it was the note on it that matched. */
  quote: string | null;
  /** The highlight or margin note it is from. */
  note_id: string | null;
  cut_start: boolean;
  cut_end: boolean;
}

/** A part of a notebook that has the words that were looked for. */
export interface NotebookMatch {
  at: number;
  parts: Passage["parts"];
  cut_start: boolean;
  cut_end: boolean;
  text: string;
  /** The editor's nodes, with their citations. */
  content: Array<Record<string, unknown>>;
}

export interface NotebookMatches {
  notebook_id: string;
  notebook_title: string;
  matches: NotebookMatch[];
  total: number;
}

export interface PaperPassages {
  paper_id: string;
  passages: Passage[];
  /** How many there are, of which the first few are sent. */
  total: number;
}

export interface LibrarySearch {
  papers: PaperPassages[];
  total_papers: number;
  /** Papers whose PDF holds no text, such as a scan. */
  without_text: number;
}

export interface SearchScope {
  folder_id?: string;
  status?: ReadingStatus;
  /** Every passage of this one paper. */
  paper_id?: string;
  /** Only the reader's notes and highlights, or only what the papers say. Left out, both. */
  own?: boolean;
}

interface AnswerEvent<T> {
  searching: string[] | null;
  /** What it is doing in the library, such as "Working out what could go where". */
  doing?: string | null;
  text: string | null;
  /** The paper's sentences found so far. */
  quotes?: Citation[] | null;
  restart: boolean;
  result: T | null;
  error: string | null;
  status: number | null;
}

/**
 * Ask for an answer, hearing the whole of it so far each time more has been written, any searches
 * run before it, and what it is doing when it was asked to change something.
 */
async function streamAnswer<T>(
  path: string,
  body: unknown,
  onText: (text: string) => void,
  onSearch?: (queries: string[]) => void,
  onStep?: (doing: string) => void,
  onQuotes?: (quotes: Citation[]) => void,
): Promise<T> {
  const response = await send(path, json("POST", body));
  let text = "";
  try {
    if (response.body)
      for await (const event of readLines<AnswerEvent<T>>(response.body)) {
        if (event.error !== null) throw new ApiError(event.error, event.status ?? 500);
        if (event.result !== null) {
          announceSaved(path);
          return event.result;
        }
        if (event.quotes) {
          onQuotes?.(event.quotes);
          continue;
        }
        if (event.searching) {
          text = "";
          onText(text);
          onSearch?.(event.searching);
          continue;
        }
        if (event.doing) {
          text = "";
          onText(text);
          onStep?.(event.doing);
          continue;
        }
        text = event.restart ? (event.text ?? "") : text + (event.text ?? "");
        onText(text);
      }
  } catch (caught) {
    if (caught instanceof ApiError) throw caught;
  }
  throw new ApiError(
    "The connection to the IntuitRead server was lost during the answer. It may still be finished: reload the page in a minute before asking again.",
    0,
  );
}

/** Half of a character, such as an emoji cut in two, which a server can't take. */
const HALF = /\\\\|\\ud[89a-f][0-9a-f]{2}/gi;
const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body)?.replace(HALF, (found) => (found === "\\\\" ? found : "")),
});

const inFolder = (folderId: string | null) => (folderId ? `?folder_id=${encodeURIComponent(folderId)}` : "");

export const pdfUrl = (paperId: string) => `${api}/papers/${paperId}/pdf`;
export const exportUrl = (paperId: string) => `${api}/papers/${paperId}/export.md`;
/** A folder's papers and notes as a .zip, whose page numbers link back to the app where it is open now. */
export const folderExportUrl = (folderId: string, app: "obsidian" | "notion") =>
  `${api}/folders/${folderId}/export/${app}.zip?${new URLSearchParams({ opened_at: window.location.origin })}`;

export const client = {
  account: () => request<Account>("/account"),
  /** Whom an invitation is for. */
  invitation: (token: string) => request<Invitation>("/account/invitation", json("POST", { token })),
  forgotPassword: (email: string) => request<void>("/account/forgot", json("POST", { email })),
  usage: () => request<Usage>("/account/usage"),
  /** `offset` is this clock less UTC, in minutes. */
  usageHistory: (offset: number) => request<UsageHistory>(`/account/usage/history?offset=${offset}`),

  teams: () => request<Team[]>("/teams"),
  createTeam: (name: string) => request<Team>("/teams", json("POST", { name })),
  renameTeam: (id: string, name: string) => request<Team>(`/teams/${id}`, json("PATCH", { name })),
  deleteTeam: (id: string) => request<void>(`/teams/${id}`, { method: "DELETE" }),
  inviteToTeam: (id: string, email: string) =>
    request<{ link: string; emailed: boolean }>(`/teams/${id}/invites`, json("POST", { email })),
  withdrawInvite: (id: string, inviteId: string) => request<void>(`/teams/${id}/invites/${inviteId}`, { method: "DELETE" }),
  joinTeam: (token: string) => request<Team>("/teams/join", json("POST", { token })),
  setTeamRole: (id: string, userId: string, role: TeamRole) =>
    request<Team>(`/teams/${id}/members/${userId}`, json("PATCH", { role })),
  removeFromTeam: (id: string, userId: string) => request<void>(`/teams/${id}/members/${userId}`, { method: "DELETE" }),
  teamKeys: (teamId: string) => request<TeamKeys>(`/teams/${teamId}/keys`),
  addTeamKey: (teamId: string, name: string, apiKey: string) =>
    request<TeamKeys>(`/teams/${teamId}/keys`, json("POST", { name, api_key: apiKey })),
  removeTeamKey: (teamId: string, keyId: string) => request<void>(`/teams/${teamId}/keys/${keyId}`, { method: "DELETE" }),
  setUsesAI: (id: string, userId: string, usesAI: boolean) =>
    request<Team>(`/teams/${id}/members/${userId}/ai`, json("PUT", { uses_ai: usesAI })),
  chooseLeavesNotes: (id: string, leavesNotes: boolean) =>
    request<Team>(`/teams/${id}/leaves-notes`, json("PUT", { leaves_notes: leavesNotes })),
  createTeamFolder: (teamId: string, name: string, access: TeamAccess) =>
    request<TeamFolder>(`/teams/${teamId}/folders`, json("POST", { name, access })),
  updateTeamFolder: (
    id: string,
    change: { name?: string; access?: TeamAccess; people?: Record<string, TeamAccess | null> },
  ) => request<TeamFolder>(`/team-folders/${id}`, json("PATCH", change)),
  deleteTeamFolder: (id: string) => request<void>(`/team-folders/${id}`, { method: "DELETE" }),
  teamPapers: (folderId: string) => request<TeamPaper[]>(`/team-folders/${folderId}/papers`),
  addTeamPapers: (folderId: string, paperIds: string[], withPdf: boolean, why = "") =>
    request<TeamPaper[]>(`/team-folders/${folderId}/papers`, json("POST", { paper_ids: paperIds, with_pdf: withPdf, why })),
  sayWhy: (id: string, why: string) => request<TeamPaper>(`/team-papers/${id}/why`, json("PUT", { why })),
  sharedLists: (folderId: string) => request<SharedLists>(`/team-folders/${folderId}/lists`),
  shareReview: (folderId: string, reviewId: string) =>
    request<TeamReview>(`/team-folders/${folderId}/reviews`, json("POST", { review_id: reviewId })),
  teamReview: (id: string) => request<TeamReview>(`/team-reviews/${id}`),
  deleteTeamReview: (id: string) => request<void>(`/team-reviews/${id}`, { method: "DELETE" }),
  callTeamPaper: (reviewId: string, paperId: string, decision: ReviewDecision) =>
    request<TeamReviewPaper>(`/team-reviews/${reviewId}/papers/${paperId}`, json("PATCH", { decision })),
  /** Hands the relevant and related papers out; with nobody, takes that back. */
  splitTeamReview: (id: string, userIds: string[], readers: 1 | 2) =>
    request<TeamReview>(`/team-reviews/${id}/split`, json("POST", { user_ids: userIds, readers })),
  removeTeamPaper: (id: string) => request<void>(`/team-papers/${id}`, { method: "DELETE" }),
  /** For the whole team: members' copies follow, except details they have changed themselves. */
  updateTeamPaper: (id: string, patch: DetailsPatch) => request<TeamPaper>(`/team-papers/${id}`, json("PATCH", patch)),
  lookupTeamPaper: (id: string, query: string) =>
    request<FoundDetails>(`/team-papers/${id}/details/lookup`, json("POST", { query })),
  /** The viewer's own copy, made the first time. */
  openTeamPaper: (id: string) => request<{ paper_id: string }>(`/team-papers/${id}/open`, { method: "POST" }),
  teamPaper: (id: string) => request<PaperInTeam>(`/team-papers/${id}`),
  /** The team folders that one of the viewer's papers is in. */
  paperTeams: (paperId: string) => request<PaperInTeam[]>(`/papers/${paperId}/teams`),
  shareNote: (teamPaperId: string, kind: SharedKind, noteId: string) =>
    request<PaperInTeam>(`/team-papers/${teamPaperId}/notes`, json("POST", { kind, note_id: noteId })),
  stopSharing: (shareId: string) => request<PaperInTeam>(`/shared-notes/${shareId}`, { method: "DELETE" }),
  replyToNote: (shareId: string, text: string) =>
    request<PaperInTeam>(`/shared-notes/${shareId}/replies`, json("POST", { text })),
  deleteReply: (id: string) => request<PaperInTeam>(`/note-replies/${id}`, { method: "DELETE" }),
  signUp: (body: { name: string; email: string; password: string; invitation?: string; bot_check?: string }) =>
    request<Account>("/account/sign-up", json("POST", body)),
  signIn: (body: { email: string; password: string }) => request<Account>("/account/sign-in", json("POST", body)),
  /** Finish a new account, or a change of address, with the code that was emailed. */
  checkEmail: (ticket: string, code: string) => request<Account>("/account/email-check", json("POST", { ticket, code })),
  changeEmail: (email: string, password: string) => request<Account>("/account/email", json("POST", { email, password })),
  /** Where to send the browser to sign in with Google, and the page to come back to. */
  startGoogle: (body: { to: string; invitation?: string }) => request<{ url: string }>("/account/google/start", json("POST", body)),
  connectGoogle: (password: string) => request<{ url: string }>("/account/google/connect", json("POST", { password })),
  disconnectGoogle: () => request<Account>("/account/google/disconnect", { method: "POST" }),
  browsers: () => request<OpenBrowser[]>("/account/browsers"),
  signOutOthers: () => request<void>("/account/sign-out-others", { method: "POST" }),
  signOut: () => request<void>("/account/sign-out", { method: "POST" }),
  resetPassword: (token: string, password: string) =>
    request<Account>("/account/reset", json("POST", { token, password })),
  renameAccount: (name: string) => request<Account>("/account", json("PATCH", { name })),
  changePassword: (current: string, next: string) =>
    request<void>("/account/password", json("POST", { current, new: next })),
  /** Go back to using one's own computer without an account. The library stays. */
  turnAccountOff: (password: string) => request<void>("/account/turn-off", json("POST", { password })),
  deleteAccount: (password: string) => request<void>("/account/delete", json("POST", { password })),
  accessKeys: () => request<AccessKey[]>("/account/keys"),
  /** The key itself is only in this answer. */
  makeAccessKey: (name: string) => request<AccessKey & { secret: string }>("/account/keys", json("POST", { name })),
  removeAccessKey: (id: string) => request<void>(`/account/keys/${id}`, { method: "DELETE" }),

  /** With a paper, also how much of it the reader's own model can take in at once. */
  aiStatus: (paperId?: string) => request<AIStatus>(`/ai/status${paperId ? `?paper_id=${paperId}` : ""}`),
  modelSettings: () => request<ModelSettings>("/ai/model"),
  findModels: (server: ModelServer) => request<ModelFound>("/ai/model/find", json("POST", server)),
  checkModel: (server: ModelServer) => request<ModelCheck>("/ai/model/check", json("POST", server)),
  useOwnModel: (body: ModelServer & { model: string }) =>
    request<ModelSettings>("/ai/model/own", json("PUT", body)),
  /** `api_key` left out keeps the saved key; "" removes it. */
  useHostedModel: (body: HostedTuning & KeyChange & { provider: HostedProvider }) =>
    request<ModelSettings>("/ai/model/hosted", json("PUT", body)),
  /** The dollars each key paid this month, by its id. */
  keysSpent: () => request<Record<string, number>>("/ai/model/keys/spent"),
  /** Switch on these ways to spend less, and no others. */
  chooseSavings: (on: string[]) => request<ModelSettings>("/ai/model/savings", json("PUT", { on })),
  /** The address of OpenAI's sign-in page. */
  signInWithChatGPT: (newAccount: boolean) =>
    request<{ url: string }>("/ai/model/chatgpt/sign-in", json("POST", { new_account: newAccount })),
  signOutOfChatGPT: () => request<ModelSettings>("/ai/model/chatgpt/sign-out", { method: "POST" }),

  folders: () => request<Folder[]>("/folders"),
  createFolder: (name: string, parent_id: string | null) =>
    request<Folder>("/folders", json("POST", { name, parent_id })),
  renameFolder: (id: string, name: string) => request<Folder>(`/folders/${id}`, json("PATCH", { name })),
  /** Into another folder or workspace, or, for null, to be a workspace of its own. */
  moveFolder: (id: string, parent_id: string | null) => request<Folder>(`/folders/${id}`, json("PATCH", parent_id ? { parent_id } : { move_to_root: true })),
  /** Null goes back to the folder's name; "" is no topic. */
  setFolderTopic: (id: string, topic: string | null) => request<Folder>(`/folders/${id}`, json("PATCH", { topic })),
  paperTopic: (paperId: string) => request<{ topic: ResearchTopic | null }>(`/papers/${paperId}/topic`),
  /** What is in it goes to the folder around it, or for a workspace to the one named. */
  deleteFolder: (id: string, moveTo?: string) => request<void>(`/folders/${id}${moveTo ? `?move_to=${moveTo}` : ""}`, { method: "DELETE" }),

  /** The code and data that go with a paper: links in its PDF and those the reader added. */
  resources: (paperId: string) => request<PaperResource[]>(`/papers/${paperId}/resources`),
  addResource: (paperId: string, url: string) =>
    request<PaperResource[]>(`/papers/${paperId}/resources`, json("POST", { url })),
  repositories: (paperId: string) => request<Repository[]>(`/papers/${paperId}/code`),
  /** Downloads the repository, unless that was done before. `again` asks for what changed since. */
  readCode: (paperId: string, url: string, again = false) =>
    request<Repository>(`/papers/${paperId}/code/read`, json("POST", { url, again })),
  codePlaces: (paperId: string, outline: Array<{ title: string; page: number }>) =>
    request<CodePlace[]>(`/papers/${paperId}/code/places`, json("POST", { outline })),
  findInPaperCode: (paperId: string, text: string) =>
    request<CodeMatch[]>(`/papers/${paperId}/code/find`, json("POST", { text })),
  /** How many papers of a folder, or of the library, name GitHub or GitLab. */
  papersWithCode: (folderId: string | null) => request<number>(`/code/papers${inFolder(folderId)}`),
  libraryCode: (folderId: string | null) => request<PaperCode[]>(`/code${inFolder(folderId)}`),
  findInLibraryCode: (folderId: string | null, text: string) =>
    request<CodeMatch[]>(`/code/find${inFolder(folderId)}`, json("POST", { text })),
  removeResource: (paperId: string, url: string) =>
    request<PaperResource[]>(`/papers/${paperId}/resources?${new URLSearchParams({ url })}`, { method: "DELETE" }),
  webLinks: () => request<WebLink[]>("/web-links"),
  /** Saves the address at once; `readWebLink` then fills in the title and papers. */
  saveWebLink: (url: string, folder_id: string | null, note: string) =>
    request<WebLink & { already_saved: boolean }>("/web-links", json("POST", { url, folder_id, note })),
  readWebLink: (id: string) => request<WebLink>(`/web-links/${id}/read`, { method: "POST" }),
  updateWebLink: (id: string, patch: { title?: string; note?: string; folder_id?: string; move_to_root?: boolean }) =>
    request<WebLink>(`/web-links/${id}`, json("PATCH", patch)),
  deleteWebLink: (id: string) => request<void>(`/web-links/${id}`, { method: "DELETE" }),

  /** Every highlight and margin note in the library, newest first. */
  notes: () => request<ReaderNote[]>("/notes"),
  notebooks: () => request<NotebookSummary[]>("/notebooks"),
  notebook: (id: string) => request<Notebook>(`/notebooks/${id}`),
  /** Every place in the notebooks where a paper is used. */
  notebookUses: (paperId: string) => request<NotebookUse[]>(`/papers/${paperId}/notebook-uses`),
  /** What the other notebooks say with the same words. Uses no AI. */
  findInNotebooks: (id: string, text: string, everywhere: boolean) => request<NotebookPassage[]>(`/notebooks/${id}/find`, json("POST", { text, everywhere })),
  /** Each place in this notebook and the others with every word, this one's first. Uses no AI. */
  searchNotebooks: (id: string, q: string, everywhere: boolean, signal?: AbortSignal) =>
    request<NotebookMatches[]>(`/notebooks/${id}/search?q=${encodeURIComponent(q)}&everywhere=${everywhere}`, { signal }),
  createNotebook: (title: string, folder_id: string | null) =>
    request<Notebook>("/notebooks", json("POST", { title, folder_id })),
  updateNotebook: (id: string, patch: { title?: string; folder_id?: string | null; pin_question?: boolean; numbered?: boolean }) =>
    request<NotebookSummary>(`/notebooks/${id}`, json("PATCH", patch)),
  /** Saves what was written over `revision`; 409 when it was changed elsewhere since. */
  /** `unwritten`: nothing that is read has changed, so it doesn't count as written in. */
  saveNotebook: (id: string, content: Record<string, unknown>, revision: number, unwritten = false) =>
    request<NotebookSummary>(`/notebooks/${id}/content`, json("PUT", { content, revision, ...(unwritten && { unwritten }) })),
  /** Every notebook with its headings, those in the trash marked. */
  notebookPlaces: () => request<NotebookPlace[]>("/notebook-places"),
  linkedFrom: (id: string) => request<LinkedFrom[]>(`/notebooks/${id}/linked-from`),
  notebookAIUse: (id: string) => request<NotebookAIUse>(`/notebooks/${id}/ai-use`),
  duplicateNotebook: (id: string) => request<NotebookSummary>(`/notebooks/${id}/duplicate`, { method: "POST" }),
  /** The notes set aside for a notebook, the last one first. */
  /** The notes of the notebook's research, or of its own folder alone. */
  findEvidence: (paperId: string, questions: string[]) => request<EvidenceCell[]>(`/papers/${paperId}/evidence`, json("POST", { questions })),
  /** About how many credits that takes: 0 where nobody is billed, null where it is not known. */
  estimateEvidence: (rows: Array<{ paper_id: string; questions: string[] }>) => request<{ credits: number | null }>("/evidence/estimate", json("POST", { rows })),
  notebookNotes: (id: string, ownFolder: boolean) => request<ReaderNote[]>(`/notebooks/${id}/notes${ownFolder ? "?own_folder=true" : ""}`),
  /** Of every notebook, the last one first. */
  pins: () => request<NotebookPin[]>("/notebook-pins"),
  noteTags: () => request<{ tags: string[] }>("/note-tags"),
  setNoteTags: (tags: string[]) => request<{ tags: string[] }>("/note-tags", { method: "PUT", body: JSON.stringify({ tags }) }),
  setPinned: (id: string, noteId: string, pinned: boolean) =>
    request<{ note_ids: string[] }>(`/notebooks/${id}/pins/${noteId}`, { method: pinned ? "PUT" : "DELETE" }),
  addNotebookImage: (file: File) => {
    const body = new FormData();
    body.set("file", file);
    return request<{ id: string }>("/notebook-images", { method: "POST", body });
  },
  /** The reader's own figures, the last one first. */
  ownFigures: () => request<OwnFigure[]>("/own-figures"),
  /** Puts a picture among them, or changes what is said of it there. */
  keepFigure: (id: string, said: { caption?: string; folder_id?: string | null }) => request<OwnFigure>(`/own-figures/${id}`, json("PUT", said)),
  deleteFigure: (id: string) => request<void>(`/own-figures/${id}`, { method: "DELETE" }),
  notebookImage: async (id: string) => (await send(`/notebook-images/${id}`)).blob(),
  /** `checking`: some are being looked up now, so ask again in a moment. */
  retractions: () => request<{ works: Retraction[]; checking: boolean }>("/retractions"),
  /** To the trash, where it stays for 30 days. */
  deleteNotebook: (id: string) => request<void>(`/notebooks/${id}`, { method: "DELETE" }),
  notebookTrash: () => request<TrashedNotebook[]>("/notebook-trash"),
  recoverNotebook: (id: string) => request<NotebookSummary>(`/notebook-trash/${id}/recover`, { method: "POST" }),
  deleteNotebookForGood: (id: string) => request<void>(`/notebook-trash/${id}`, { method: "DELETE" }),
  /** The last one first, without the writing as it is now. */
  notebookVersions: (id: string) => request<NotebookVersion[]>(`/notebooks/${id}/versions`),
  notebookVersion: (id: string, version: string) =>
    request<NotebookVersion & { content: Record<string, unknown> }>(`/notebooks/${id}/versions/${version}`),
  /** Keeps the writing as it is now under a name. */
  keepNotebookVersion: (id: string, name: string) => request<NotebookVersion>(`/notebooks/${id}/versions`, json("POST", { name })),
  nameNotebookVersion: (id: string, version: string, name: string) =>
    request<NotebookVersion>(`/notebooks/${id}/versions/${version}`, json("PATCH", { name })),
  /** `revision` is of the writing on screen, which becomes a version itself. */
  restoreNotebookVersion: (id: string, version: string, revision: number) =>
    request<Notebook>(`/notebooks/${id}/versions/${version}/restore?revision=${revision}`, { method: "POST" }),
  /** Those on the words of a notebook, with the replies and the resolved ones. */
  notebookComments: (id: string) => request<NotebookComment[]>(`/notebooks/${id}/comments`),
  addNotebookComment: (id: string, comment: { body: string; place?: CommentPlace; thread_id?: string }) =>
    request<NotebookComment>(`/notebooks/${id}/comments`, json("POST", comment)),
  updateNotebookComment: (id: string, comment: string, change: { resolved?: boolean; place?: CommentPlace }) =>
    request<NotebookComment>(`/notebooks/${id}/comments/${comment}`, json("PATCH", change)),
  /** The link to a notebook for others. `available` is whether anyone could reach this copy by one. */
  notebookShare: (id: string) => request<NotebookShare>(`/notebooks/${id}/share`),
  /** The link is told this once. One that was there stops working. */
  shareNotebook: (id: string, expiresAt: string) => request<NotebookShare>(`/notebooks/${id}/share`, json("POST", { expires_at: expiresAt })),
  changeNotebookShare: (id: string, expiresAt: string) => request<NotebookShare>(`/notebooks/${id}/share`, json("PATCH", { expires_at: expiresAt })),
  unshareNotebook: (id: string) => request<void>(`/notebooks/${id}/share`, { method: "DELETE" }),
  /** With its replies, when it is the first of a thread. */
  deleteNotebookComment: (id: string, comment: string) => request<void>(`/notebooks/${id}/comments/${comment}`, { method: "DELETE" }),
  outsideSources: () => request<OutsideSource[]>("/outside-sources"),
  addOutsideSource: (details: OutsideSourcePatch & { title: string }) =>
    request<OutsideSource>("/outside-sources", json("POST", details)),
  updateOutsideSource: (id: string, patch: OutsideSourcePatch) =>
    request<OutsideSource>(`/outside-sources/${id}`, json("PATCH", patch)),
  deleteOutsideSource: (id: string) => request<void>(`/outside-sources/${id}`, { method: "DELETE" }),
  /** The details of a web page, DOI, arXiv ID or title. Nothing is saved. */
  lookUpSource: (query: string) =>
    request<FoundDetails & { source_url: string | null }>("/outside-sources/lookup", json("POST", { query })),

  papers: (params: { folder_id?: string; q?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.folder_id) query.set("folder_id", params.folder_id);
    if (params.q) query.set("q", params.q);
    const suffix = query.size ? `?${query}` : "";
    return request<PaperSummary[]>(`/papers${suffix}`);
  },
  /** Passages inside the papers, and in the reader's notes on them. Uses no AI. */
  searchInside: (q: string, scope: SearchScope, signal?: AbortSignal) => {
    const query = new URLSearchParams({ q });
    for (const [key, value] of Object.entries(scope)) if (value || value === false) query.set(key, String(value));
    return request<LibrarySearch>(`/search?${query}`, { signal });
  },
  paper: (id: string) => request<Paper>(`/papers/${id}`),
  upload: (file: File, folder_id: string | null, { allow_duplicate = false }: AddOptions = {}) => {
    const body = new FormData();
    body.set("file", file);
    if (allow_duplicate) body.set("allow_duplicate", "true");
    if (folder_id) body.set("folder_id", folder_id);
    return request<AddedPaper>("/papers/upload", { method: "POST", body });
  },
  zoteroCollections: (user_id: string, api_key: string) =>
    request<ZoteroCollection[]>("/import/zotero/collections", json("POST", { user_id, api_key })),
  zoteroImport: (body: {
    user_id: string;
    api_key: string;
    collection_key?: string;
    collection_name?: string;
    parent_id?: string;
    limit: number;
  }) => request<ZoteroImportResult>("/import/zotero", json("POST", body)),
  connections: () => request<Connection[]>("/connections"),
  connectObsidian: (vault: string) => request<Connection[]>("/connections/obsidian", json("PUT", { vault })),
  connectNotion: (token: string) => request<Connection[]>("/connections/notion", json("PUT", { token })),
  syncConnections: () => request<Connection[]>("/connections/sync", { method: "POST" }),
  bringBackNotes: (app: Connection["app"]) => request<Connection[]>(`/connections/${app}/bring-back`, { method: "POST" }),
  disconnect: (app: Connection["app"]) => request<Connection[]>(`/connections/${app}`, { method: "DELETE" }),
  importLink: (link: string, folder_id: string | null, options: AddOptions = {}) =>
    request<AddedPaper>("/papers/import", json("POST", { link, folder_id, ...options })),
  /** Puts a paper in another research too, as a copy without notes. One that is there already is returned. */
  copyPaper: (id: string, folder_id: string) => request<AddedPaper>(`/papers/${id}/copies`, json("POST", { folder_id })),
  updatePaper: (
    id: string,
    patch: Partial<Pick<Paper, "summary" | "saved_note" | "folder_id" | "reading_status" | "cite_key" | "details_source"> & PaperDetails> & {
      move_to_root?: boolean;
      /** What the summary was written over; refused with a 409 when something else is saved by now. */
      summary_over?: string[];
    },
  ) => request<Paper>(`/papers/${id}`, json("PATCH", patch)),
  /** Look a paper's record up by DOI, arXiv ID or title; with no query, from its PDF. */
  lookupDetails: (id: string, query: string) =>
    request<FoundDetails>(`/papers/${id}/details/lookup`, json("POST", { query })),
  /** Remember the page the reader is on, for Continue reading. Marks a new paper In progress. */
  opened: (id: string, page: number) => request<Paper>(`/papers/${id}/opened`, json("POST", { page })),
  deletePaper: (id: string) => request<void>(`/papers/${id}`, { method: "DELETE" }),
  duplicates: () => request<DuplicateGroup[]>("/duplicates"),
  /** Moves the reader's work in the other copies to the kept one, then deletes them. */
  mergeDuplicates: (keepId: string, mergeIds: string[]) =>
    request<Paper>("/duplicates/merge", json("POST", { keep_id: keepId, merge_ids: mergeIds })),
  backlinks: (id: string) => request<Backlink[]>(`/papers/${id}/backlinks`),

  highlights: (paperId: string) => request<Highlight[]>(`/papers/${paperId}/highlights`),
  createHighlight: (
    paperId: string,
    body: { page_number: number; rects: Rect[]; quote: string; note?: string; color?: HighlightColor; tags?: string[] },
  ) => request<Highlight>(`/papers/${paperId}/highlights`, json("POST", body)),
  updateHighlight: (id: string, patch: { note?: string; color?: HighlightColor; tags?: string[] }) =>
    request<Highlight>(`/highlights/${id}`, json("PATCH", patch)),
  deleteHighlight: (id: string) => request<void>(`/highlights/${id}`, { method: "DELETE" }),

  marginNotes: (paperId: string) => request<MarginNote[]>(`/papers/${paperId}/margin-notes`),
  createMarginNote: (paperId: string, body: { page_number: number; y: number; text: string; tags?: string[] }) =>
    request<MarginNote>(`/papers/${paperId}/margin-notes`, json("POST", body)),
  updateMarginNote: (id: string, patch: { text?: string; y?: number; tags?: string[] }) =>
    request<MarginNote>(`/margin-notes/${id}`, json("PATCH", patch)),
  deleteMarginNote: (id: string) => request<void>(`/margin-notes/${id}`, { method: "DELETE" }),

  explain: (
    paperId: string,
    body: {
      target: ExplainTarget;
      level: Level;
      page_number?: number;
      text?: string;
      image_base64?: string;
      save_to_chat?: boolean;
      label?: string;
      /** A question of the reader's own about the region, instead of a general explanation. */
      question?: string;
      /** Answer with the strongest model: slower and dearer. */
      hard?: boolean;
    },
    onText: (text: string) => void,
  ) => streamAnswer<Explanation>(`/papers/${paperId}/explain/stream`, body, onText),
  chat: (paperId: string) => request<ChatMessage[]>(`/papers/${paperId}/chat`),
  ask: (
    paperId: string,
    body: { question: string; level: Level; focus_text?: string; outside?: boolean; hard?: boolean; fresh?: boolean; attachments?: Attachment[] },
    onText: (text: string) => void,
    onStep: (doing: string) => void,
  ) =>
    streamAnswer<ChatMessage[]>(
      `/papers/${paperId}/chat/stream`,
      body,
      onText,
      (queries) => onStep(`Searching for ${queries.join("; ")}`),
      onStep,
    ),
  /** Clear the chat (questions and explanations) or the Cite searches. */
  clearChat: (paperId: string, scope: "chat" | "cite" = "chat") =>
    request<void>(`/papers/${paperId}/chat?scope=${scope}`, { method: "DELETE" }),
  /** `fresh` asks the AI even if this very question was answered before. */
  /** Find the paper's own sentences that answer a question, hearing of each as it is found. */
  cite: (paperId: string, question: string, fresh: boolean, onQuotes: (quotes: Citation[]) => void) =>
    streamAnswer<ChatMessage[]>(`/papers/${paperId}/cite/stream`, { question, fresh }, () => undefined, undefined, undefined, onQuotes),
  /** The paper's passages that share the most with a question. Uses no AI. */
  passages: (paperId: string, question: string) =>
    request<PaperPassage[]>(`/papers/${paperId}/passages?q=${encodeURIComponent(question)}`),
  /** Teach a term step by step (one short AI call the first time), hearing it as it is written. */
  teach: (
    paperId: string,
    body: { term: string; meaning: string; context: string; level: Level; simpler: boolean },
    onText: (text: string) => void,
  ) => streamAnswer<Lesson>(`/papers/${paperId}/concepts/stream`, body, onText),
  memory: (paperId: string) => request<Memory>(`/papers/${paperId}/memory`),
  /** `opened` puts the paper ahead of others waiting to be read. */
  prep: (paperId: string) => request<Prep>(`/papers/${paperId}/prep`),
  /** The paper is still open: keeps the AI from forgetting it, which would make the next answer slow and dear. */
  keepReady: (paperId: string) => request<void>(`/papers/${paperId}/keep-ready`, { method: "POST" }),
  updateMemory: (paperId: string, notes: string) =>
    request<Memory>(`/papers/${paperId}/memory`, json("PUT", { notes })),

  prerequisites: (paperId: string) => request<Prerequisites | null>(`/papers/${paperId}/prerequisites`),
  /** The Guide once the write of it that is under way ends; null when none is. */
  awaitPrerequisites: (paperId: string) =>
    request<Prerequisites | null>(`/papers/${paperId}/prerequisites?wait=true`),
  findPrerequisites: (paperId: string, level: Level, deeper: boolean) =>
    request<Prerequisites>(`/papers/${paperId}/prerequisites`, json("POST", { level, deeper })),
  listChat: (path: ListPath) => request<ListMessage[]>(`/${path}/chat`),
  askList: (
    path: ListPath,
    question: string,
    level: Level,
    onText: (text: string) => void,
    onSearch: (queries: string[]) => void,
    onStep: (doing: string) => void,
    /** From a notebook: what is selected, and the paragraph being written. Of a folder: whether the
     * question is known to ask for a way to organize it. */
    more?: { selection: string; paragraph: string } | { organize: boolean },
  ) => streamAnswer<ListMessage[]>(`/${path}/chat/stream`, { question, level, ...more }, onText, onSearch, onStep),
  /** Make the proposed changes with these IDs. Uses no AI. */
  applyChanges: (messageId: string, chosen: string[]) => request<ListMessage>(`/changes/${messageId}/apply`, json("POST", { chosen })),
  dismissChanges: (messageId: string) => request<ListMessage>(`/changes/${messageId}/dismiss`, { method: "POST" }),
  /** The conversation with the assistant that changed things in the library. It takes no more. */
  pastAssistantChat: () => request<ListMessage[]>("/assistant/chat"),
  /** Take back what was changed for one message. */
  undoChanges: (messageId: string) => request<{ kept: string[] }>(`/changes/${messageId}/undo`, { method: "POST" }),
  /** Passages of the papers in the same research that share the most with a sentence of the reader's. Uses no AI. */
  findSources: (text: string, folderId: string | null) => request<Nearby>("/sources/find", json("POST", { text, folder_id: folderId })),
  /** Papers with all their details, for a reference list. */
  papersToCite: (ids: string[]) => request<Paper[]>("/papers/to-cite", json("POST", { ids })),
  /** For each entry of a paper's reference list, what the library knows of it. Uses no AI. */
  knownReferences: (paperId: string, references: string[]) =>
    request<KnownReference[]>(`/papers/${paperId}/references`, json("POST", { references })),
  /** The works that a sentence of a paper cites. Uses no AI. */
  sentenceCites: (paperId: string, quote: string, page: number) =>
    request<WantedWork[]>(`/papers/${paperId}/sentence-cites`, json("POST", { quote: quote.slice(0, 20_000), page })),
  /** What a cited paper says itself, beside the sentence that cites it. Uses no AI. */
  citedPassage: ({ paperId, ...citation }: { paperId: string; reference: string; context?: string; at?: number; claim?: string }) =>
    request<CitedPassage>(`/papers/${paperId}/cited-passage`, json("POST", citation)),
  oftenCited: (folderId: string | null) =>
    request<OftenCited>(`/often-cited${inFolder(folderId)}`),
  /** The record of the work that a reference names, from the paper databases. */
  findReference: (reference: string) => request<CheckedPaper | null>("/references/find", json("POST", { reference })),
  /** Its chat is still open: keep the papers quick to ask about. Costs nothing most of the time. */
  keepListReady: (path: ListPath) => request<void>(`/${path}/keep-ready`, { method: "POST" }),
  clearListChat: (path: ListPath) => request<void>(`/${path}/chat`, { method: "DELETE" }),


  reviews: () => request<ReviewSummary[]>("/reviews"),
  review: (id: string) => request<Review>(`/reviews/${id}`),
  startReview: (body: ReviewRequest) => request<Review>("/reviews", json("POST", body)),
  moveReview: (id: string, folder_id: string | null) => request<void>(`/reviews/${id}`, json("PATCH", { folder_id })),
  deleteReview: (id: string) => request<void>(`/reviews/${id}`, { method: "DELETE" }),
  /** Have the best model rate up to 20 papers that only have a first rating. */
  checkReviewPapers: (reviewId: string, paper_ids: string[]) =>
    request<ReviewPaper[]>(`/reviews/${reviewId}/check`, json("POST", { paper_ids })),
  decideReviewPaper: (reviewId: string, paperId: string, decision: ReviewDecision) =>
    request<ReviewPaper>(`/reviews/${reviewId}/papers/${paperId}`, json("PATCH", { decision })),
  /** The text of a Word, PDF, LaTeX, Markdown or text file. Nothing is saved. */
  readDraftFile: (file: File) => {
    const body = new FormData();
    body.set("file", file);
    return request<{ title: string; text: string }>("/manuscripts/read", { method: "POST", body });
  },
  draftChecks: () => request<DraftCheckSummary[]>("/manuscripts"),
  draftCheck: (id: string) => request<DraftCheck>(`/manuscripts/${id}`),
  checkDraft: (body: DraftCheckRequest) => request<DraftCheck>("/manuscripts", json("POST", body)),
  deleteDraftCheck: (id: string) => request<void>(`/manuscripts/${id}`, { method: "DELETE" }),
};

export const reviewExportUrl = (id: string, kind: "bib" | "ris" | "csv", papers: "kept" | "relevant" | "all") =>
  `${api}/reviews/${id}/export.${kind}?papers=${papers}`;
export const teamReviewExportUrl = (id: string, kind: "bib" | "ris" | "csv", papers: "kept" | "all") =>
  `${api}/team-reviews/${id}/export.${kind}?papers=${papers}`;
export const memoryUrl = (paperId: string) => `${api}/papers/${paperId}/memory.md`;
