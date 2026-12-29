# IntuitRead MCP server

Lets Claude (Claude Desktop, Claude Code) or any other MCP client use your IntuitRead library:
find papers, read them, add new ones, and write the notes, reviews, reading maps and Guides you will
see in the app. It runs on your computer and talks to the IntuitRead app you started with `docker compose up`.

Setup steps are in the main [README](../README.md#use-intuitread-from-claude).

## Tools

| Tool | What it does |
|---|---|
| `search_library` | List or search papers (title and your summary), optionally in one folder. |
| `list_folders` | Folders as paths, with paper counts. |
| `get_paper` | A paper's metadata, abstract, your summary and note counts. |
| `get_paper_text` | The paper's extracted text, page by page (long papers come in parts). |
| `add_paper` | Add a paper from an arXiv ID/URL, a DOI or a PDF link, into a folder (created if missing). Skips papers already in the library. |
| `create_folder` | Create a folder or nested path such as `Thesis/Related work`. |
| `move_paper` | Move a paper to a folder, or to the top level. |
| `list_notes` | A paper's highlights and margin notes. |
| `add_highlight` | Highlight a passage, with an optional hover note. The quote must appear word for word in the paper. |
| `add_margin_note` | Write a Markdown note in the margin of a page. |
| `update_summary` | Add to (or, if asked, replace) the paper's Summary panel. |
| `get_paper_memory` | Read the paper's memory file: reading notes and past chat. |

These save work that the assistant did itself, in the place where IntuitRead's own AI would have put
it. None of them uses the app's AI key.

| Tool | What it does |
|---|---|
| `start_literature_review` | Search the paper databases for a question and return the first papers to rate. |
| `rate_review_papers` | Save ratings with a reason and a quote from the abstract, and get the next papers. |
| `follow_review_citations` | Add papers found through the citations of the best ones. |
| `finish_literature_review` | Group the relevant papers into themes and close the review. |
| `continue_literature_review` | Pick up a review that was left unfinished. |
| `list_literature_reviews`, `get_literature_review` | Read saved reviews. |
| `save_review_answer` | Save an answer in a review's Ask AI chat. |
| `find_reading_map_candidates` | Search the paper databases for papers that could go on a reading map. |
| `create_reading_map` | Save a reading map, adding its papers to the library first. |
| `list_reading_maps`, `save_reading_map_answer` | Read saved maps, and save an answer in a map's chat. |
| `get_guide_and_summary` | Read a paper's Guide, AI summary and summary comparison. |
| `save_guide`, `save_ai_summary`, `save_summary_comparison` | Write them. A saved one is replaced. |
| `save_answer`, `save_explanation`, `save_found_quotes` | Save an answer, an explained passage or found quotes in the reader. |
| `search_inside_papers`, `find_related_passages` | Search the text of every paper, or find passages like a given one. |
| `save_folder_answer` | Save an answer in a folder's chat, with quotes from its papers. |

Quotes are checked against the paper's text, and work with a quote that isn't there is not saved.
There are no delete tools, so an assistant cannot remove papers or notes.

## Settings

Set these as environment variables (in Claude Desktop, under `"env"` in the config):

| Variable | Default | Meaning |
|---|---|---|
| `INTUITREAD_CONNECTION` | unset | For the desktop app: the file that says where it is. **Help > Use from Claude** in the app sets it, and the others are then not needed. |
| `INTUITREAD_API_URL` | `http://localhost:8000` | Where the IntuitRead API runs. |
| `INTUITREAD_WEB_URL` | `http://localhost:3000` | Used for the reader links the assistant gives you. |
| `INTUITREAD_API_KEY` | unset | A key from **Account settings** in IntuitRead, if you have an account there; otherwise the app's `WRITE_API_KEY`, if you set one. |

## Develop

```bash
cd mcp-server
uv venv && uv pip install -e '.[dev]'
uv run ruff check . && uv run mypy intuitread_mcp && uv run pytest
```

Tests use an in-memory fake of the API, so they need neither the app nor network access.
