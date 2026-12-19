# IntuitRead MCP server

Lets Claude (Claude Desktop, Claude Code) or any other MCP client use your IntuitRead library:
find papers, read them, add new ones and leave notes you will see in the reader. It runs on your
computer and talks to the IntuitRead app you started with `docker compose up`.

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

There are no delete tools, so an assistant cannot remove papers or notes.

## Settings

Set these as environment variables (in Claude Desktop, under `"env"` in the config):

| Variable | Default | Meaning |
|---|---|---|
| `INTUITREAD_API_URL` | `http://localhost:8000` | Where the IntuitRead API runs. |
| `INTUITREAD_WEB_URL` | `http://localhost:3000` | Used for the reader links the assistant gives you. |
| `INTUITREAD_API_KEY` | unset | The app's `WRITE_API_KEY`, if you set one. |

## Develop

```bash
cd mcp-server
uv venv && uv pip install -e '.[dev]'
uv run ruff check . && uv run mypy intuitread_mcp && uv run pytest
```

Tests use an in-memory fake of the API, so they need neither the app nor network access.
