# IntuitRead

A focused workspace for understanding research papers. Add a paper, read it with highlights and
margin notes, and ask an AI to explain any sentence, paragraph, equation or figure at the level you
choose. Every explanation cites the exact sentences of the paper it rests on, and quotes that cannot
be found word for word in the PDF are dropped.

![Reader with a hover note on a highlight and a margin note linking to a paper](docs/images/reader-notes.png)

## Open the app on your computer

You need about 10 minutes and 3 GB of free disk space. These steps work on Mac, Windows and Linux.

1. **Install Docker Desktop** from https://www.docker.com/products/docker-desktop/ and open it.
   Wait until it says Docker is running.
2. **Get the code.** Either click the green **Code** button on this page and choose
   **Download ZIP**, then unzip it, or run:

   ```bash
   git clone https://github.com/RyGuy108/intuitread.git
   ```

3. **Open a terminal in the `intuitread` folder.** On a Mac, open Terminal and type `cd `
   (with a space), drag the folder into the window and press Enter. On Windows, open the folder,
   click the address bar, type `powershell` and press Enter.
4. **Create the settings file** by copying `.env.example` to `.env`:

   ```bash
   cp .env.example .env        # Mac or Linux
   copy .env.example .env      # Windows
   ```

   You can leave it as it is. The app then runs in demo mode, where explanations are placeholders.
   For real AI explanations, open `.env` in any text editor and paste a Claude API key after
   `ANTHROPIC_API_KEY=` (get one at https://console.anthropic.com). Calls are billed to that key.
5. **Start the app:**

   ```bash
   docker compose up --build
   ```

   The first start takes a few minutes. It is ready when the messages stop scrolling.
6. **Open http://localhost:3000** in your browser and drop in a PDF or paste an arXiv link.

To stop the app, press `Ctrl+C` in the terminal. To start it again later, run
`docker compose up` in the same folder. Your papers and notes are kept between runs.

If something goes wrong: make sure Docker Desktop is open, and that nothing else is using ports
3000, 8000 or 5432 (a database already installed on your computer often uses 5432; quit it first).

## What the MVP does

| Area | Feature |
|---|---|
| Add papers | Upload PDFs (or drop them), or paste an arXiv link/ID, a DOI (open-access PDFs, via OpenAlex) or a direct PDF link. |
| Zotero import | Copy a whole Zotero library or one collection, using a read-only Zotero API key. PDFs stored in Zotero come across as they are; other items are fetched by arXiv ID or DOI. |
| Outline and pages | A sidebar beside the paper, collapsed to a labeled strip when a paper opens. It lists the paper's sections (from the PDF's bookmarks or, when it has none, from its headings) and page thumbnails; click either to jump. |
| Your layout | Drag the side panel's grip to move it left or right, drag its edge to resize it, drag its tabs to reorder them, and press ] to hide it. The toolbar can hide margin notes. The reader remembers your layout. |
| Highlights | Drag across as many sentences as you like, even past the end of a page onto the next, and pick a colour. Add a note to a highlight; the note stays hidden until you hover the highlight. |
| Margin notes | Click anywhere in the margin beside a page to write a note anchored at that height. Notes wrap and get narrower when the side panel is widened. |
| Equations in notes | The **∑ Equation** button under any note box (or Ctrl+Shift+E) opens a visual equation editor with symbol palettes, like the one in Google Docs. It inserts LaTeX that the note renders. |
| Summary | A per-paper summary panel, with an optional AI first draft you can edit. |
| Notes | Every highlight and margin note in page order. Edit or delete any of them in place. |
| Chat and Explain | One chat per paper. Select text and choose **Explain**, or **Ask in chat** to attach it and then press Explain or ask a question. **Snip** mode (S): click an equation, figure or table, or drag a box, and its image is explained. Answers cite the paper. |
| Memory | Explanations and questions share one memory, kept as a Markdown file per paper (`memory/<paper id>.md` in storage) that the assistant reads before every answer. Open **Memory** in the chat to add notes for the assistant or download the file. |
| Level | Explanations for a high-school student, undergrad, grad student or expert. |
| Library | Nested folders, drag papers onto folders, search titles and summaries. |
| Your notes, your files | Notes are Markdown. `[[Paper title]]` links notes to papers, each paper lists its backlinks, and you can export one paper as `.md` or the whole library as an Obsidian vault (.zip). |

Out of scope for now: discovery/search, two-way Zotero and Obsidian sync, the mind-map view, accounts.

## How it works

- **Backend** (`backend/`): FastAPI, SQLAlchemy (async) and Alembic on PostgreSQL. PDFs are stored on
  disk and their text is extracted per page with pdfium. The AI layer (`app/ai/`) sends the full
  paper text plus the request to Claude (`claude-opus-5-5` by default) and asks for JSON with the
  explanation and supporting quotes. The paper text sits in a cached prefix, so repeat questions
  on the same paper are cheaper. `app/services/evidence_validator.py` checks every quote against
  the extracted text and attaches its page number.
- **Frontend** (`frontend/`): Next.js and React. pdf.js renders pages with a selectable text layer;
  highlights are stored as page-relative rectangles so they survive zoom. Markdown and LaTeX math
  render with react-markdown and KaTeX.
- **Demo mode**: with no `ANTHROPIC_API_KEY`, a stand-in explainer quotes the paper's own
  sentences so every flow works offline and in tests. The reader shows a banner when this is on.

Reused from [research-atlas](https://github.com/RyGuy108/research-atlas): the FastAPI/Next.js/Postgres
setup, arXiv and OpenAlex clients, the paper model, the evidence validator, observability and CI.

## Run locally (for developers)

With Docker:

```bash
cp -n .env.example .env   # add ANTHROPIC_API_KEY for real explanations
docker compose up --build
```

Open http://localhost:3000. The API docs are at http://localhost:8000/docs.

Without Docker (Python 3.12+, Node 22, a PostgreSQL database):

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install -e '.[dev]'
export DATABASE_URL=postgresql+asyncpg://intuitread:intuitread@localhost:5432/intuitread
alembic upgrade head
uvicorn app.main:app --reload
```

```bash
cd frontend
npm ci
npm run dev
```

## Checks

```bash
make check   # ruff, mypy, pytest, eslint, tsc, vitest, next build
```

Tests never call the real API: they use fakes and the demo explainer.

## Known gaps

- No accounts yet: anyone who can reach the API can read the library. `WRITE_API_KEY` guards
  changes but is a stopgap. Do not host it publicly before adding auth.
- PDFs live on local disk; move to object storage (S3/R2) before hosting.
- Scanned PDFs without a text layer only work with the snip tool.
- A highlight that spans two pages is saved on the first page only.
