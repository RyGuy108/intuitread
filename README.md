# IntuitRead

A focused workspace for understanding research papers. Add a paper, read it with highlights and
margin notes, and ask an AI to explain any sentence, paragraph, equation or figure at the level you
choose. Every explanation cites the exact sentences of the paper it rests on, and quotes that cannot
be found word for word in the PDF are dropped.

![Reader with a hover note on a highlight and a margin note linking to a paper](docs/images/reader-notes.png)

## Download the app

The app has everything in it: no Docker, no terminal, no account. Your papers and notes stay on your
computer.

| Your computer | Download | The first time you open it |
| --- | --- | --- |
| Mac with Apple silicon (M1 or later) | [IntuitRead-mac-apple-silicon.dmg](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-mac-apple-silicon.dmg) | Drag IntuitRead to Applications and open it. When macOS says it can't check the app, click **Done**, open **System Settings > Privacy & Security**, scroll down and click **Open Anyway**. |
| Mac with Intel | [IntuitRead-mac-intel.dmg](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-mac-intel.dmg) | The same. |
| Windows 10 or 11 | [IntuitRead-windows.exe](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-windows.exe) | If Windows says it protected your PC, click **More info**, then **Run anyway**. |
| Ubuntu, Debian, Mint | [IntuitRead-linux-x64.deb](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-linux-x64.deb) ([ARM](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-linux-arm64.deb)) | Open it with your software installer, or run `sudo apt install ./IntuitRead-linux-x64.deb`. |
| Other Linux | [IntuitRead-linux-x64.AppImage](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-linux-x64.AppImage) ([ARM](https://github.com/RyGuy108/intuitread/releases/latest/download/IntuitRead-linux-arm64.AppImage)) | Allow it to run as a program in its properties, or run `chmod +x` on it, then open it. |

Mac and Windows show those warnings because the app is not signed with a paid certificate yet.
[Every version](https://github.com/RyGuy108/intuitread/releases) has a list of checksums.

- **New versions:** on Windows and as an AppImage, the app updates itself when you quit it. On a Mac
  and as a .deb, it tells you when there is a new version to download.
- **Your library** is in one folder: **File > Show Library Folder**. The app keeps copies of its
  database in `backups` there, one a day for five days and one before each update.
- **From the Docker version:** the app offers to bring over your library when you first open it, or
  choose **File > Bring Over Library from Docker**. The Docker version is not changed, and afterwards
  the two are separate.
- **With Claude Desktop or Claude Code:** choose **Help > Use from Claude**.
- Accounts and teams are only in the hosted version.

## Open the app with Docker

This is the same app in your browser, for developers and for sharing it on a server. You need about
10 minutes and 3 GB of free disk space. These steps work on Mac, Windows and Linux.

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
   For real AI explanations, start the app and enter a Claude or OpenAI API key under
   **Settings**, then **AI model** (see below), or put it in `.env` after `ANTHROPIC_API_KEY=` or
   `OPENAI_API_KEY=`. Calls are billed to that key.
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

Only your own computer can open the app. To let others on your network reach it, see `LISTEN_ON` in
`.env.example`, and make an account first: without one, whoever reaches the app sees your library.

## Choose the AI: Claude or ChatGPT, model and effort

Open **Settings** at the bottom of the library's sidebar, then **AI model**, or click
the model's name above a chat.

- **Claude** (recommended) needs a key from [platform.claude.com](https://platform.claude.com/settings/keys).
- **ChatGPT, with your plan** uses your ChatGPT Plus or Pro plan: click **Continue with ChatGPT** and
  sign in. Your use counts toward the plan's limits, which you can see and change under
  [Manage usage](https://chatgpt.com/settings/usage) in ChatGPT.
- **ChatGPT, with an API key** needs a key from [platform.openai.com](https://platform.openai.com/api-keys)
  and is billed by use. A ChatGPT subscription does not pay for this one.
- **Several API keys** can be saved side by side, each with a name, such as one from each person's
  account. Click **Add another key** and select the one that pays. When it runs out of credit, the
  next one takes over and your question is sent again, unless you untick that. This happens only when
  the account is out of credit or at its spending limit, not when the AI is busy. The dialog shows
  what each key paid this month, and the line above a chat says who pays now. Anthropic asks people
  not to pass their keys around: to use someone else's account, have them invite you to their
  organization and make a key of your own there.
- **Model for reading papers** writes the Guide, explanations and answers. **Model for harder
  work** plans and rates literature reviews and answers in the review chats. Each is listed with
  its price.
- **Effort** is how long they think before they answer. Leave it on **Recommended** unless you have a
  reason not to:

  | Task | Model | Recommended effort |
  | --- | --- | --- |
  | Background reading notes | The cheapest | Medium |
  | Guide, Explain, questions, Find, Ask this folder, organizing a folder | For reading papers | Medium |
  | Rating papers in a literature review | The cheapest, then the one for harder work | Low |
  | Planning a review | For harder work | Medium |
  | The themes of a review | For reading papers | Medium |
  | **Think harder** | For reading papers | High |

  You can pick one level for everything you see instead. Low is quickest and checks its work less.
  High can help throughout with hard papers. Extra high and max take much longer and cost more,
  often for little gain. Ratings stay on low, and background notes never go above medium.

  This follows [Anthropic's advice](https://platform.claude.com/docs/en/build-with-claude/effort) on
  where to start; answers at each level have not been compared in IntuitRead. Your own model is asked
  not to think first when it runs on your computer or network, because that takes many times longer
  there. A larger model is likely to help more.

IntuitRead checks the key with its maker, for free, before it saves it. The key is kept in the app's
storage folder, is sent only to that maker, and is never shown again. What is chosen here wins over
`.env`. If the chosen AI fails you see the error; papers are never sent to another one instead.

Signing in with ChatGPT is a preview by OpenAI for open-source apps and apps that run on your own
computer, so it works only when IntuitRead is open at `localhost`. A paid or hosted version of
IntuitRead would need OpenAI's approval first ([interest form](https://openai.com/form/sign-in-with-chatgpt-interest/),
[terms](https://openai.com/policies/sign-in-with-chatgpt-terms/)). The sign-in is kept in the app's
storage folder and never leaves your computer except to go to OpenAI. IntuitRead uses the plan only
when you ask for something.

## Connect Obsidian or Notion

Open **Obsidian and Notion** at the bottom of the library's sidebar. Once connected, every paper that
you have highlighted or written something on gets a note there: why you saved it, your
highlights and your margin notes, each with a link back to its page in IntuitRead (while the app is
running). Notebooks go there too once they have a title. Their passages and citations link to the note
on the paper and to the page; figures are named, without their picture. A few seconds after you change something in IntuitRead, it changes there too.

It goes one way. What you write or change in Obsidian or Notion stays as it is and is not copied
back. IntuitRead only updates a part that still reads the way it left it, puts new highlights with the
others, and never makes a note again that you deleted unless you press **Bring back**. Deleting a
paper in IntuitRead leaves its note there.

- **Obsidian, with the desktop app:** choose your vault from the list, or paste its folder. The notes
  go into a folder named IntuitRead. You can move and rename them.
- **Obsidian, with Docker:** put the folder of your vault in `.env` after `OBSIDIAN_VAULT=`, run
  `docker compose up` again, then connect it.
- **Notion:** make a token under
  [Personal access tokens](https://www.notion.so/developers/tokens) with the **Notion API** capability
  and paste it. IntuitRead makes a private page named IntuitRead, with a page inside it for each paper and notebook.
  You can move them. The token is kept in the app's storage folder and is sent only to Notion. Notion
  tokens expire after a year at most; connecting with a new one goes on with the same pages. In a
  workspace on the Business or Enterprise plan, an owner may first have to allow these tokens.

A copy that is hosted for others has neither yet. **Export** on a folder's page works everywhere.

## Use your own model (experimental)

IntuitRead can answer with a model of your own instead of Claude: one that runs on your computer, or
a hosted one you have a key for. Claude stays the recommended choice. Smaller models make more
mistakes, above all with equations and long papers, and are slow on a laptop.

1. **Run a model.** The simplest way is [Ollama](https://ollama.com/download). Install it, then run
   `ollama pull qwen3:4b` in a terminal. [LM Studio](https://lmstudio.ai) works too: load a model,
   give it a context length of 16,000 or more, and start its local server.
2. **Choose it in IntuitRead.** Open **Settings** at the bottom of the library's sidebar, then
   **AI model**, and pick **Your own model**. Click **Find models**, choose one, click **Test this
   model**, then **Use this model**. For a hosted model, enter the base URL of its
   OpenAI-compatible API and your key.

What to know:

- **Privacy.** With a model on your computer, the AI sends no paper text, notes or questions off it.
  Titles, DOIs and search topics still go to arXiv, Crossref, OpenAlex and Semantic Scholar, and
  arXiv IDs to DataCite. Claude reads each paper as it is added, so switch before adding one you
  want to keep off the internet. IntuitRead never falls back to Claude by itself: if your model
  fails, you see the error.
- **Long papers.** A model that can't hold the whole paper gets the pages that matter most to each
  question, and a line above the paper says so. Find still searches every page. Raise **Context
  size** to fit more, if your computer has the memory.
- **Snips** need a model that reads images, such as `gemma3:4b`.
- **On Linux with Docker**, Ollama has to accept connections from the container: start it with
  `OLLAMA_HOST=0.0.0.0 ollama serve`, behind a firewall. Mac and Windows need nothing extra.
- Your key is kept in the app's storage folder and sent only to the address it was entered for.
- To see how a model does on every feature, choose it in the app and run the check under
  [Checks](#checks). It can take hours on a laptop.
- **Which model.** Use the largest your computer runs comfortably, 4B or more. A 1.7B model answered
  simple questions about a real paper but got summaries, reading order and exact quotes wrong.

## Use IntuitRead from Claude

IntuitRead comes with an MCP server, so Claude can work in your library for you. You can ask
Claude Desktop or Claude Code to find related papers and add them to a folder, write a literature
review or a paper's Guide, or answer questions about a paper. The results appear in
IntuitRead next to the ones its own AI writes. Reviews and Guides say that your own
assistant wrote them.

Claude does the thinking on your own Claude plan. IntuitRead only searches the paper databases,
checks quotes and saves the results, so none of this uses the app's AI key, and it works without
one. The server runs on your computer and talks to the app, so start the app first (see above).

1. **Install uv**, a Python tool runner, from https://docs.astral.sh/uv/getting-started/installation/.
   On a Mac: `curl -LsSf https://astral.sh/uv/install.sh | sh`. Then run `which uv` and note the
   path it prints (for example `/Users/you/.local/bin/uv`).
2. **Find the full path of the `intuitread` folder.** In a terminal inside it, run `pwd`.
3. **Claude Desktop:** open Settings, then Developer, then **Edit Config**. This opens
   `claude_desktop_config.json`. Add the `intuitread` entry below (keep any servers already
   there inside `mcpServers`), with your two paths in place of the examples:

   ```json
   {
     "mcpServers": {
       "intuitread": {
         "command": "/Users/you/.local/bin/uv",
         "args": ["run", "--directory", "/Users/you/intuitread/mcp-server", "intuitread-mcp"]
       }
     }
   }
   ```

   Quit Claude Desktop fully (Cmd+Q) and open it again. IntuitRead now shows in the chat's
   connectors menu. The first start takes a few seconds while uv installs the server.

   **Claude Code:** run this once, with your path:

   ```bash
   claude mcp add intuitread -- uv run --directory /Users/you/intuitread/mcp-server intuitread-mcp
   ```

4. **Try it:** "Find 5 recent papers related to *Attention Is All You Need* that build on sparse
   attention, add them to my IntuitRead folder *Thesis/Related work*, and give me a one-line note
   on why each matters."

More to ask for:

- "Make a literature review in IntuitRead on whether sparse attention keeps accuracy on long
  documents." IntuitRead finds the papers, Claude rates them, and the review fills in as it goes.
- "Write the Guide for the paper I added last, at novice level."
- "What do the papers in my *Thesis* folder disagree on? Save the answer in the folder's chat."

IntuitRead refuses to show a quote that isn't in the paper, whoever wrote it. Results appear when
you go back to the IntuitRead window. A review that Claude leaves unfinished for an hour is shown as
stopped, and you can ask Claude to carry on with it.

To get new tools after updating IntuitRead, rebuild the app (`docker compose up --build`), quit Claude Desktop fully and open it again (in Claude
Code, start a new session).

If you made an account in IntuitRead, Claude needs a key: open **Settings**, then **Account**, at the foot of
the sidebar, make one under **Use from Claude**, and put the line it gives you in the `intuitread`
entry, `"env": {"INTUITREAD_API_KEY": "ir_..."}`. Without an account, a key is needed only if you
set `WRITE_API_KEY` in `.env`; use that one. The full list of tools is in [mcp-server/README.md](mcp-server/README.md).

## Report a bug or send feedback

In the app, choose **Feedback** at the foot of the library's sidebar, or **Send feedback** under **⋯** while
reading a paper or writing in a notebook, on the sign-in page, and under **Help** in the desktop
app. Say what is broken, missing or confusing, and it goes straight to the people who make
IntuitRead. Leave your email if you'd like an answer.

With it go a few details about your copy that help find the cause: which release, which screen,
your browser, the window size, the theme, and the last errors the page ran into. The popup shows
them before you send, and you can leave them out. Nothing from your papers, notes or notebooks is
sent.

If it can't be sent, for example without internet, the popup keeps what you wrote and offers to
post it as a [GitHub issue](https://github.com/RyGuy108/intuitread/issues/new) instead. Anyone can
read those, so your email is left out there.

Reports arrive at a small receiver, [feedback-inbox/](feedback-inbox/README.md). To send none from
a copy you build yourself, build the frontend with `NEXT_PUBLIC_FEEDBACK_URL` set to nothing.

## Accounts

On your own computer IntuitRead needs no account. **Create an account** in the menu at the top right of the library
makes one: the papers, notes and folders already there become that account's, and IntuitRead asks
people to sign in from then on. Anyone else who makes an account gets an empty library of their own.
People see only what is theirs, in the app and through the API.

- To use IntuitRead from Claude with an account, make a key in **Account settings** (see above).
- **Account settings**, under your initials at the top right, changes your email address and password, and
  shows the browsers you are signed in on, with a button to sign out everywhere else.
- **Continue with Google** appears once you have made keys for it
  ([how](docs/hosting.md#sign-in-with-google)). It makes an account, signs in to one, or is connected
  to one in Account settings.
- Forgot a password? `docker compose exec backend python -m app.reset_password you@example.com`
  prints a link that sets a new one. It works once, for two hours.
- **Stop using an account**, in Account settings, goes back to opening without signing in and keeps
  the library. It is offered while you have the only account.
- **Delete account**, at the end of Account settings, deletes the account with its papers, notes and
  notebooks for good, after asking for the password. If it was the only account on your own computer,
  IntuitRead opens there as new. Whoever set up a copy that others use can't delete theirs while
  other accounts are there.
- Under "AI model", the first account chooses the AI for everyone who uses this copy.

## Teams

A team shares folders of papers and the notes its members choose. It needs accounts. Each team has a
**team workspace**, which every member finds under **Team** in the menu of workspaces. The folders under
**Shared with the team** are seen by everyone in it. The papers, folders, notebooks, literature reviews and
open tabs that you have in the same workspace are yours alone until you share them. **New team workspace**
in that menu makes one; its owner invites people by email address, with a link that works once and for
that address only. On a copy that runs on your own computer the link opens on that computer alone, so
a team of several computers needs IntuitRead on a server ([docs/hosting.md](docs/hosting.md)).

- **Papers.** Choose **Add papers** in a shared folder, or select papers and choose **Share with team**, or
  drag them onto a shared folder. Whoever opens one they don't have gets a copy of their own, in their part
  of the team workspace. A folder can let members add and remove papers or only
  read, with exceptions for single people.
- **PDFs.** A teammate's copy of a paper on arXiv is downloaded from arXiv, in the version the team has.
  Any other PDF is passed on only when the person sharing it says they may;
  without it, teammates see the paper's details and shared notes, and read it with a PDF of their own.
- **Notes are private until shared.** The people button on a highlight, margin note or
  an AI answer shows it to the team, and takes it back. A shared note changes along with the original.
  Teammates see it on the page with its writer's name and in the reader's **Team** tab, where they can
  compare summaries and reply. **Export team notes** saves them as one Markdown file.
- **One reference list.** A folder's **References** view lists its papers in the style you choose, with
  one `.bib` or `.ris` file for all of them. Correcting a paper there corrects it in every member's
  copy, except a detail they changed themselves. In the reader, correcting your own copy can correct
  the team's too.
- **Reviews.** **Share with team** on a finished literature review gives the team a
  copy to screen together: each paper shows who keeps and who skips it, the work can be split between
  people (one or two for each paper), and the kept papers go into the folder. The screening log (CSV)
  has everyone's calls.
- **Owners** manage people and see how many new papers the AI took on for each, never private notes.
- **"Bo in Vision lab shared a note on this."** Citations in a paper, and the results of a literature
  review, say when a teammate has shared notes on that work, with a link to them. Only shared notes count:
  nobody sees what others have read. No AI is used.
- **Why it matters.** Each paper in a team folder can say why it matters to the team, and the list names
  who has shared notes on it, for people who join later.
- Someone who leaves takes their shared notes along, unless they chose **Leave a copy with the team if I
  leave** in the team's popup. The copy keeps their name and place on the page and no longer changes; an
  owner can take it down. Papers they added stay with the team, and everyone keeps their own copies. The
  workspace stays with whoever leaves as a personal one, with what was theirs in it.
- **Free for members who don't use AI.** Reading, notes and the team's folders cost nothing. On the Team
  plan an owner ticks **Uses AI** for each person the plan is to cover, and those share one allowance.
  Anyone else's AI use is on their own plan (see docs/hosting.md).
- **API keys.** Owners of a team on Team Plus or Team Pro can add API keys in the team's settings. They pay once
  the plan's credits are used up, one after another. Members never see them, nobody can read one back,
  and a key is removed when whoever added it leaves.

Websites can't be shared with a team yet.

## What the MVP does

| Area | Feature |
|---|---|
| First-time guide | A short tour points out the main tools the first time the library opens, and another does so in the first paper. Skip or Escape ends it. **Show the tour** in the menu at the top right of the library, or in the reader's ⋯ menu, opens it again. |
| Add papers | Upload PDFs (or drop them; the paper is there at once, and its citation details follow from arXiv and Crossref, see **Citation details**), or paste an arXiv link/ID, a DOI (no key needed; the PDF comes from arXiv, an open copy OpenAlex knows, or the publisher's page) or a direct PDF link. A paper that is already in the library is not added again unless you ask for a second copy. |
| Duplicate papers | When a main folder, with the folders inside it, has a paper more than once (the same arXiv ID, DOI or title), a notice on **Papers** lists the copies. Choose the one to keep: highlights, notes, chat, your summary and reading progress move to it, and the other copies are deleted after you confirm. |
| Zotero import | Copy a whole Zotero library or one collection, using a read-only Zotero API key. PDFs stored in Zotero come across as they are; other items are fetched by arXiv ID or DOI. Highlights with their comments, and notes, come along on the page where they were made. A paper you already have is not added again but gets the highlights it lacks, found by their words when your PDF is another copy; importing again adds only what is new. Notes on a paper as a whole go to the top of its first page. Boxes around figures and drawings without a comment are left out. |
| Outline and pages | A sidebar beside the paper, collapsed to a labeled strip when a paper opens. It lists the paper's sections (from the PDF's bookmarks or, when it has none, from its headings) and page thumbnails; click either to jump. |
| Separate windows | **Open in its own window**, in the **⋯** menu of a paper and the bar of a notebook, moves it to a window of its own, to read beside another paper or on a second screen. **⋯** in the library and in the list of notebooks does it too. The windows work as one: **Add to notebook** puts a passage in the notebook that is open in another window, links open in the window that has the paper, at the right sentence, and what you save in one shows in the others straight away, also when the same notebook is open twice. The next window opens where you left the last, at the size you gave it. In a browser, allow pop-ups for IntuitRead when it asks. |
| Picking up where you left off | Open IntuitRead again and it is as you left it: the same paper, at the same spot and zoom, with the same side panel, the same open sections and the question you were still typing. It holds after a crash too. Papers and notebooks that were in windows of their own are offered back with one click. The place is kept on your computer, not on the server. |
| Your layout | Click **L** or **R** by the side panel's tabs to move it to the left or the right (or drag the letter there), drag its edge to resize it, and press ] (or its arrow) to collapse it to a strip with an icon for each tab. The strip's ✕ hides it fully, and **Show panel** in the toolbar brings it back. The toolbar can hide margin notes. The reader remembers your layout. |
| Highlights | Drag across as many sentences as you like, even past the end of a page onto the next, and pick a colour. Add a note to a highlight; the note stays hidden until you hover the highlight. |
| Margin notes | Click an empty spot in the shaded margin beside a page to write a note anchored at that height, or press **A** with nothing selected. Notes stay near their spot and never overlap: those that don't fit there fold into a stack, such as **4 notes**, which opens on a click. **Save to notebook too** puts the note in your notebook at the same time. Notes wrap and get narrower when the side panel is widened. |
| Keyboard shortcuts | Press **?** in the reader, or choose **Keyboard shortcuts** in the ⋯ menu, for the whole list. With text selected: E explains it, H highlights it, A adds a note, Shift+C copies or cites it, Shift+N puts it in your notebook. With nothing selected, A starts a margin note. J and K turn the page; O, G and M show the outline, the figures and the margin notes. Each button's tooltip names its key. |
| Zoom | Pinch on a trackpad or touch screen, hold Ctrl or ⌘ and scroll, or press Ctrl or ⌘ with + and −. Ctrl or ⌘ and 0, or a click on the percentage, fits the page to the window. While you type in the side panel these keys zoom the whole app instead, as the browser does. |
| Folder path | The folder a paper is in, with the folders around it and any team folders, stands above its title. Click one to open it. |
| Equations in notes | The **∑ Equation** button under any note box (or Ctrl+Shift+E) opens a visual equation editor with symbol palettes, like the one in Google Docs. It inserts LaTeX that the note renders. |
| Find | **Find** in the toolbar, its own tab in the side panel, F, or Ctrl+F (⌘F on a Mac). Type a word and each place that has it is listed as you type, with its page; this uses no AI. Ask a question and press **Find answers** to get back only the paper's own sentences that answer it, each shown as soon as it is found. Click a sentence to jump to it and see it flash on the page. When nothing in the paper answers it, Find says so. **Follow up in chat** carries the sentences into the chat, which shares Find's memory. |
| Citation details | When a paper is added, its record is looked up: arXiv for a preprint (and Crossref too when arXiv lists the published DOI), Crossref by the DOI printed on the first page, then by title. A record is used only when its title is the one on the PDF's first page. A conference paper with no DOI (NeurIPS, ICML, ICLR) is completed from OpenAlex with its volume, pages and page in the proceedings, which is then cited instead of the arXiv copy. **Edit citation details** (the Cite panel, the Overview tab or the ⋯ menu) corrects any field, sets your own BibTeX key, and can look a record up again by DOI, arXiv ID or title, for instance to cite the published version of a preprint. |
| Cite this paper | **Cite** in the toolbar (press C): the in-text citation, the full reference, the LaTeX citation and the BibTeX or BibLaTeX entry, each with Copy, plus `.bib` and `.ris` downloads. Styles: APA 7, IEEE, Chicago author-date, MLA 9, Harvard, Nature, Vancouver and ACM, formatted by [Citation.js](https://citation.js.org) from the official CSL styles. **Any journal or style…** searches the 10,000 other journals and universities in the collection that Zotero uses, shows an example before you pick one, and opens a `.csl` file of your own. A style is fetched from GitHub when you choose it, then kept in the browser. LaTeX commands: `\cite`, natbib `\citep`/`\citet`, biblatex `\parencite`/`\textcite`/`\autocite`. The reference is copied with its italics. The reader remembers your style and command. |
| Reference lists | **Export > Reference list** on a folder's page, **Export** on the papers you select, or **References** under an answer of the AI lists those papers in your style, in the style's own order, with 2020a and 2020b told apart. Copy the list, or download it as BibTeX, RIS, text or CSV. Entries that lack an author, year or journal are marked, and can be corrected there. An answer's papers are numbered in the order it cites them. No AI is used. |
| Find a source | **Find a source** under a note on a highlight or over the writing in a notebook looks through your papers for passages close to the sentence you select, or the one you are in. Read one, then **Cite** puts its citation with the page after the sentence, as a link to the paper. No AI is used: passages are found by the words they share, so a point made in quite different words can be missed. |
| Cite a passage | Select text and choose **Copy or cite**: the quote with its citation, only the text, the citation with its page, or the LaTeX citation with the page (`\citep[p.~3]{key}`). The page is the one printed on the paper when the PDF carries page labels or its page count matches the published page range; otherwise the PDF page, and the menu says which. |
| Citations in the paper | In-line citations such as [12] or (Kingma & Ba, 2014) are clickable. Hover to read the reference, click to jump to it in the reference list, then **Back to page N** (or Alt+Left) to return. Uses the PDF's own links when it has them; otherwise the reference list is read from the text (numbered, lettered and author-year lists). Links to sections, figures and web addresses work too. Scanned PDFs and superscript citation numbers without links are not recognised. |
| See the cited passage | Hover a citation and choose **See the cited passage** (or click the citation and use the button beside **Back to page N**). The sentence that cites is shown beside the closest sentences of the cited paper, with their pages; click one to open that paper there. When such a sentence cites another paper itself, follow it to the source. No AI is used and nothing says whether the claim holds: that is yours to judge. Sentences are found by the words they share, so a point made in quite different words can be missed; when none is close, that is said and the paper's opening is shown. The cited paper has to be in your library, and **Add** looks it up and adds it when there is an open copy. |
| Citations that know your library | In the text of a paper, a blue line marks citations of papers you have, a purple one those a teammate has shared notes on, and a dotted line those that two or more of your other papers cite too. Hovering says whether you have read it and why you saved it. At the top of a folder, and of a workspace's **Papers**, **Show them** lists the works that at least two papers there cite and you don't have, with which papers cite each and a button to add it. This is counted from the reference lists in the PDFs, without AI, so a list that is hard to read can leave a work out. |
| Figures and equations in place | Rest the pointer on "Figure 3", "Table 2", "Eq. (5)" or "from (5)" to see it right there, with its caption, or for an equation with the lines after it that say what its symbols mean. If it is already in view, it is outlined instead. **Keep open** holds it at the top of the side panel while you read on; click the words to go to it, then **Back to page N**. No AI is used. Works from the PDF's text, so not in scanned PDFs; equations need a printed number at the right of the column. |
| Figures | **Figures** in the reader toolbar swaps the pages for a grid of every figure and table with its caption. **Go to page** jumps to it; **Explain** sends it to Ask; **Keep open** holds it in the side panel. Found from the PDF's text, so scanned PDFs show none. |
| Notes | Write a note on the page you are at from the top of the Notes tab, and save it there or in your notebook too. Below it is every highlight and margin note in page order. Edit or delete any of them in place, or add all those shown to your notebook at once. |
| Chat and Explain | One chat per paper. Select text and choose **Explain**, or **⋯** and **Ask in chat** to attach it and then press Explain or ask a question. **Snip** mode (S): drag a box around an equation, figure or table, then choose **Explain**, **Margin note** to write a note beside it, or **Add to notebook**. Answers appear word by word as they are written, with their quotes, checked against the paper, at the end. They come from the paper alone; tick **Outside papers** to let a question bring in other work, or **Think harder** to have the strongest model answer that one question. |
| Memory | Explanations and questions share one memory, kept as a Markdown file per paper (`memory/<paper id>.md` in storage) that the assistant reads before every answer, with older messages shortened. Open **Memory** in the chat to add notes for the assistant or download the file. |
| Before you read | The Guide tab in the reader, with a level picker, the concepts to know before starting, each with what it means, a small example, where this paper needs it and **Explain more**, and the papers to read first in reading order, mostly from the paper's own references. Written when you press **Create the Guide**, then saved. |
| Your research question | Each folder can hold one research question, for all its papers and the folders inside it. Write it with **Add research question** in the reader, or **Research question…** in a folder's ⋯ menu. While you read, it has a slim bar of its own under the header, where **Research question** opens and closes it. In **Literature review**, one click uses it as the question to search with; nothing runs until you start the search. Papers added from a review go into a folder that keeps the review's question. |
| Guides for your question | The Guide also looks at the paper for your research question or, without one, the folder's name, plus your note on why you saved the paper. It adds **Where to look for your research**: places to read closely, each with a question to answer yourself. Each is tied to a sentence of the paper, the rest of the Guide is asked for as before, and when nothing in the paper bears on it, it says so. Part of the same AI call. When the question changes, nothing is written again until you ask. |
| Terms explained | Click an underlined term in the Guide for what it means in plain words, an example, and where the paper relies on it. This is written along with the Guide, for your level, whichever model writes it. **Explain it step by step** teaches the idea from what you already know, with a worked example and the more basic ideas it builds on, which open the same way; **Explain it more simply** tries another way in. For a word that is not underlined, select it anywhere in the side panel and press **What does this mean?**, or type it under the Guide's concepts. Each explanation is one short AI call the first time, which sends a few passages and not the whole paper, and is saved. |
| Selecting papers | In the library, drag down the checkboxes, or drag a box over the papers from the empty space under the list. ⌘/Ctrl-click adds one, Shift-click extends, ⌘/Ctrl-A selects all. The bar that appears moves, marks or deletes them together. Drag a paper by any part of its row onto a folder in the sidebar, or onto **Home** to take it out of its folder; if it is selected, the others go with it. |
| Literature review | For finding the papers on a question quickly. State the question; the AI words it as several searches and writes inclusion criteria (or write both yourself). Every search runs in OpenAlex, Semantic Scholar and arXiv, duplicates are merged, and the AI rates each paper against the question from its title and abstract, with a reason and a sentence from the abstract that is checked to be there. A small model rates them all and the strongest model rates the best of them again; papers with only a first rating say so, and can be checked on request. Citations of the best matches are followed to catch papers the searches missed (a paper with no abstract scores 6 of 10 at most, so it stays under Related until you keep it), and the relevant papers are grouped into themes that map the field. Go through the results with Keep and Skip (J, K, Y, N on the keyboard), export the reference list in any style, BibTeX, RIS or a CSV screening log, and add the kept papers to a folder. It belongs to the workspace it was started in, and can be moved to another from the list. Each search is saved with its queries and counts so it can be checked and run again. The AI never adds a paper of its own. |
| Ask AI about a list | **Ask AI** at the top of a finished literature review opens a chat about the papers in it: where to start, how they differ, what is missing. Papers it names are links that bring them into view, and it can only name papers in the list. Its quotes are checked against their abstracts. When the list can't settle a question (is this a gap, what is missing, find me a topic), it searches OpenAlex, Semantic Scholar and arXiv itself and answers from what it finds, with links to those papers, **Add** buttons and the searches it ran. Each review keeps its own conversation. One AI call per question, or two when it searches. |
| Checked recommendations | AI recommendations are only leads. Every recommended paper is looked up by title in Semantic Scholar, OpenAlex and arXiv, and shown only if a record matches. The record supplies the authors, year and the arXiv ID or DOI used to add it; invented or misremembered titles are left out and counted. |
| Level | How much explanations assume you know: Novice, Intermediate, Advanced or Expert. A Novice explanation opens with a short version in everyday words; **Show more** opens the rest, with its key terms and quotes. |
| Workspaces | One for each project, and you are always in one. You start in one called **Unnamed workspace**, which is yours to name. Its name stands at the foot of the sidebar; click it to go to another or make one, and press the three dots beside any of them to edit or delete it. The menu lists your **personal** workspaces, and the **team** workspaces you share with others ([Teams](#teams)). A workspace is never inside another one; folders are for that. Everything under it is of that workspace alone: its folders, papers, websites, notebooks, literature reviews and research question, and its own row of open tabs: go to another workspace and its tabs are there, come back and yours are as you left them. The app opens in the workspace you used last. The sidebar with **Home** and the folders stays at the left beside papers and notebooks too: click another paper there to open it in a tab, or hide the sidebar with the button at its top. The choice is remembered. Each has four views: **Recent**, with a Continue reading line and the papers and notebooks you used last, **Papers**, **Notebooks** and **Literature review**. Search (⌘K or Ctrl+K) looks in the open workspace or folder; **All workspaces** under it looks everywhere. A paper can be in several workspaces, with its own notes in each: add it again, or choose **Also add to another workspace** in its menu. What is saved without saying where, such as a paper Claude adds, goes into your first workspace. An outermost folder you already had is a workspace. Deleting one asks which other workspace to move its papers, notebooks, websites and reviews to. You always keep at least one. |
| Moving things | Click the folder beside a paper, or choose **Move…** for papers, notebooks, websites and folders. It asks where to in two parts: **To a folder in this workspace**, and **To another workspace**, which takes it out of this one together with its notes. Type to find a folder by name, or make a new folder or workspace on the way. You can also drag things onto a folder, or onto the workspace's name to drop them on another workspace. A note says where they went, with **Undo**. |
| Library | The papers of the open workspace, in nested folders (**Home**, above them, leads back to the workspace's first page; make one with the **+** beside Folders), a Continue reading line, search, status filter and sort. Each paper has a reading status and remembers its last page. Show papers as a **list**, as a **grid** of cards, or in **columns**, folder beside folder, where the arrow keys go through them and what you choose is described at the end. The way up from a nested folder stands above its name. Add papers and websites from one menu. |
| Websites | **Add**, then **Website link** saves a blog post, course or other page to a folder, with a note on why you kept it. Its title is filled in from the page, and the arXiv, DOI and PDF links on it are listed, so a paper can be added to the same folder in one click. Websites are listed among the papers of their folder, in the same order, and can be dragged to another folder; search covers their titles, notes and linked papers. The page itself stays on its site: its text is not saved, searched or sent to the AI. A site that refuses to be read is still saved as a link. |
| Organize a folder | In **Ask this folder** (or **Workspace AI** at the top of a workspace), ask for a way to organize it: "sort these by method", "put the surveys in a folder of their own", "merge these two folders". The AI sees the titles and abstracts of what is there and suggests new folders and what goes in each: papers, websites and notebooks. Nothing changes by itself. Each change has a checkbox, as has each paper in it, so clear what you don't want and press **Apply**, or **Don't apply**. **Undo** then puts everything back, except what you have changed since. It only works inside the folder you ask in, and never deletes anything but an empty folder. One AI call, or two when you type the request yourself; applying and undoing use none. |
| Ask a folder | **Ask this folder** at the top of a folder asks one question of every paper in it and in the folders inside it, along with your highlights, notes and summaries. Each claim is followed by a page that opens the paper at the sentence behind it; the back button returns to the answer, and the sentences are also listed under it. The app searches the papers' text first, which takes a fraction of a second and no AI, and sends the closest passages with the start of every paper. The AI points to sentences by number and never copies them, so a citation can't be made up; it can still be read wrongly, so check the ones you rely on. One AI call per question, or two when it asks for other words to be looked for. Each folder keeps one conversation. Scans have no text to search, and the answer names those it left out. Saved websites are not read. |
| Media | The **Media** tab of a workspace or folder keeps what goes with its papers: figures you made, photos, videos, recordings, and documents such as slides, Word and Excel files. Drop files on the page, or choose **Add files**. Pictures, videos and recordings open in the page; documents are downloaded to open in their own program. Each can have a caption, and is dragged to another folder like a paper. Your pictures are also under **Figures** beside every notebook of the workspace, to put in the writing. A picture can be 10 MB and another file 200 MB. PDFs go under **Papers**. |
| Notebooks | Your own writing, kept with the papers it is about: the **Notebooks** view of a workspace or folder has those in it, and **New notebook** starts one there. Drag a notebook onto another folder to move it. **Notebooks** of a workspace has all of them, by folder or by when they were last changed, with how each one starts, and a way to go on with the last one. It saves as you type, with headings, lists, tables, equations and pictures of figures. If the same notebook was written in on two sides at the same moment, you choose which version to keep, or keep both. It opens again where you were, with the same lists and filters beside it. A folder's research question can stay above the writing. |
| Tabs for notebooks and papers | What you open gets a tab in one row, notebooks and papers together, and stays in one row while you read and write. Each workspace has a row of its own, which also stands over its list in the library. **+** or Ctrl+P (⌘P on a Mac) lists what is in the folder you are in first, then the rest of that research, folder by folder; type a part of a name, an author or a folder to find one of them. It keeps to that research; from something in no folder, **All folders** shows the rest. Enter alone goes back to the one before. Two tabs with the same name also show their folder. Drag a tab to another place in the row. A right-click on a tab (or Shift+F10) shows it on the left, on the right or alone, or closes it. A notebook keeps its place, and mostly what can be undone, while you are in another notebook or paper. |
| Two side by side | Drag a tab onto the screen: the half it would land on lights up and says what it takes the place of, and Escape cancels. That works for two papers, two notebooks, or one of each. **Open something beside this** in the bar of a notebook or the **⋯** menu of a paper, a right-click on a tab, and Ctrl+Enter after Ctrl+P do the same. The two share one joined tab, and clicking it later brings both back; you can have several such pairs. A blue line marks the side you used last, which the keyboard shortcuts are for. A tab by itself opens there and the other side stays, so you can keep one notebook open and go through your papers beside it. The button at the end of the joined tab separates the two, and the ✕ of a side shows only the other one; both keep their tabs. Each notebook has its own notes, references and questions. Drag the line between the two to resize. What you drag from one to the other is copied, with its link to the paper. The tabs and both sides are there again when you come back. For a second screen, a notebook can still have a window of its own. |
| Drafting a paper in a notebook | Type **/** in a line, or press the **+** beside it, to add a heading, list, quotation, table, picture, equation (`$x^2$` works too) or code block. Drag the handle beside a line to move it, also to the notebook beside it, or click it to change, copy or delete it. One light row has the common formatting; strikethrough, superscript and subscript are behind the arrow beside **U**. Add pictures of your own by picking, pasting or dropping them (PNG, JPEG, GIF or WebP, up to 10 MB each), and drag their edge to resize them. Pictures, figures and tables can have a caption. **Find and replace** (Ctrl+F or ⌘F in the writing, or under **⋯**) never changes a paper's quoted words. The button beside the notebook's name shows an outline made from your headings, and one at the right folds the notes away. |
| Layout of a notebook | Rest the pointer on a picture or figure and press the layout button: it can stand at the left or right with the text around it, or on its own at the left, in the middle or at the right. Drag its edge to resize it. The toolbar aligns and indents lines, colors and highlights words, and makes checklists. Drag the line between two columns of a table, and merge or split cells in its menu. **Insert** also has a table of contents that follows your headings, page breaks, special characters, and **Paper outline** for the usual sections of an article, review, thesis chapter or proposal. **Page setup** in the **⋯** menu sets the font, line spacing, paper, margins, section numbers, page numbers and authors, which go along to PDF, Word and LaTeX. It also has two columns, line numbers, words for the top of each page, and leaving the authors out for blind review; these show in the files only, and a PDF has no line numbers. Click the word count to see it for each section, or for what you selected, and to set a word limit for the whole or for a section. |
| Suggested edits | **Suggest edits** in the **⋯** menu of a notebook marks what you type and delete from then on, so you or a co-author can accept or reject each change, or all of them, in the bar over the writing. Word counts and the AI leave out what is suggested to go. A Word file has them as its own tracked changes; other exports are as if all were accepted. Changes to pictures, tables and paragraph breaks are made at once. |
| Theorems, definitions and lists | **Insert**, **Theorem or definition** adds a numbered block; its first word is a menu with lemma, hypothesis, assumption, example, proof and others, and **@** refers to it by its number. Type **/list** for a list of the figures, the tables, or the abbreviations you spelled out, as in "randomized controlled trial (RCT)". LaTeX gets theorem environments. |
| Moving sections and focus | Drag a heading in the **Outline** to move its whole section, or press Alt and an arrow key on it. **Focus on one paragraph** in the **⋯** menu dims the rest while you write. **Curly quotes and dashes**, there too, turns straight quotes, `--` and `...` into “ ”, – and … as you type. Ctrl+Alt+C and Ctrl+Alt+V (⌥⌘ on a Mac) copy and paste formatting. |
| Open a Word file | **Add**, **Open a Word file** in the library makes a notebook of a .docx, up to 50 MB: headings, lists, tables, pictures, footnotes, equations, and tracked changes as suggested edits. Comments, page headers and text boxes stay behind, and citations come in as plain words. The file is read in your browser. |
| Your notes while you write | The highlights and margin notes of the notebook's research stand beside the writing: those on every paper in the main folder it is under, folder by folder, starting with the notebook's own. Choose **Only** its own folder to see fewer. A notebook in no folder has the notes on papers in no folder. Drag one in, or press **Insert**: the paper's words keep the link to their exact sentence, and your own words stay yours to edit. **Relevant**, **All notes** and **Pinned** are the three lists. One search box matches the words and then what is close in meaning. Filter by paper, folder, type, color, tag, date, and whether a note is used in this notebook yet; each choice is a label you can take off, and pressing a tag on a note lists the others with it. Relevant follows the paragraph you are in, or the words you select, and changes only when you pause. Notes that fit well come first, those that only may fit are listed apart, and nothing is listed when nothing fits; the section's heading and the research question only help to order them; right-click any passage for **Find related thoughts**. Nothing is sent anywhere: the comparison of meanings runs in your browser with a small table of word meanings, which is weaker than an AI on unusual phrasing. |
| Tags on notes | Tag a highlight or margin note where you wrote it or in a notebook, to find it by later. Set up your tags at the start under **Settings**, **Note tags**: type several with commas between them, such as `critiques, observations`, or press a suggestion. They are offered on every note, in every workspace. |
| Pins for each notebook | Every notebook has its own pinned notes. **Pin** on a note in the reader lists the notebooks of the paper's workspace: tick one or several, or name a new one. They are then under **Pinned** beside that notebook's writing, and in no other. |
| A notebook beside a paper | **Notebook** in the reader (press N) lists the notebooks of the paper’s workspace, with the one you last used with that paper or its folder first, and a new one at the end. None opens or is made until you choose, also when you add something first. The arrow beside **Notebook**, or the notebook's own name at the top of it, goes to another one or starts one. Select text and choose **Add to notebook**, or drag it there; a snip, a figure, a table or an equation goes in the same way. While the notebook is closed it goes to the end of it and you stay with the paper, with **Undo** and **Open** at hand; **Add to another notebook…** is in the selection's **⋯** menu. Click a passage or citation in the notebook to go to its sentence in the paper, which opens beside the notebook. On a phone the tabs go from one to the other. |
| References in a notebook | Type **@** to cite a paper, or a page, figure, table or equation in it: **Page or figure** (or Tab) opens the paper, where you pick a page or type its number, `3-5` for several. **References** beside the writing lists your papers with everything in them that can be cited, and adds an outside source: paste the address of an article and its details are filled in for you to check, or type them. Rest the pointer on a citation, passage or figure to see that place in the paper without leaving the page. The reference list follows the citations by itself, in any of the citation styles. |
| Figures in a notebook | **Figures** beside the writing shows the figures and tables of the papers in the notebook's workspace, those the notebook cites first. **Insert** or drag one into the writing with its caption and citation, **Cite** it, or click it to open its page. **Your figure** adds pictures of your own (or drop or paste them there), each with a caption; they stay for every notebook in the workspace until you delete them, and notebooks that show one keep it. The search looks through the captions of every paper. Found from the PDFs' text, without AI. |
| The trail behind a sentence | Click a sentence in a notebook and open **Trail**: the passage it cites, your note on that passage with its date, and the works the passage itself cites. Click one of those to see what that work says in its own words, and so on back. Going the other way, every highlight and margin note in the reader says where in your notebooks it is **Used in**, and a click goes there. It is all looked up in your papers and notebooks, without AI. |
| Footnotes and numbers in a notebook | **Footnote** in the **/** menu puts a small number in the sentence and opens a box to write the note in. The notes are listed at the end of the writing. **Number figures, tables and equations**, in the **⋯** menu of a notebook, gives each a number in the order they stand; **@** then also refers to them, and the references follow when something is moved. A figure from a paper keeps the paper's own label in its caption. Word gets real footnotes, numbers and cross-references that it can update, and LaTeX gets `\footnote`, `\caption`, `\label` and `\ref` |
| Evidence tables | **Insert**, **Evidence table** in a notebook puts your papers down the side and up to three questions along the top. Write the answers yourself, or click an empty cell to fill it from one of your highlights in that paper; **Insert** on a note and dragging it to a cell do the same. **Find answers…**, in the cell's box or in the **Table** menu, looks for the rest. It first says how many cells it will fill and about how many credits that uses. An answer is shown only with a sentence that is in the paper word for word: click the cell, or press Ctrl+Enter (⌘Enter on a Mac) in it, to see the sentence and its page and to open the paper there. **Not reported** means the paper doesn't say, **Not found in the text** that the quote of an answer isn't in the paper, and **Failed** that it couldn't be looked up. Cells with something in them are never changed. To add a paper, add a row and cite the paper in its first cell. Exports name the page of each quote. |
| Argument outlines | **Insert**, **Argument outline** in a notebook adds a claim with your notes on it under **Supports**, **Disagrees** and **Unsure**. Drag a note over it and let go on the side it is on, or press **Add to the outline** on the note, which is there once the notebook has an outline. A group shows only when something is in it, and the arrow beside the claim folds them away. Every passage keeps its link to the paper. **Turn into headings** makes headings of the claim and its groups, with the notes under them as they are; undo brings the outline back. In an exported file the claim is in bold, over each group's name and notes. |
| Links between notebooks | Type **[[** in a notebook to link to another one of the same research, or to a heading in it or in this one. The link goes by the name the notebook and heading have now, so renaming them breaks nothing. When the notebook is deleted the link stays readable and says so, and it works again once the notebook is recovered. **Linked from**, at the bottom of **Trail**, lists the sentences in other notebooks that link to this one. In an exported file a link is its words |
| Retracted papers | A citation of a work that was retracted has a small red mark in the notebook. Rest the pointer on it to see what is known and when it was checked, with a link to look for the notice. **Export** says how many cited works were retracted, and exports as before. What you have and cite is looked up in OpenAlex by its DOI or arXiv ID, in the background and again each week. OpenAlex doesn't say why something was retracted. A work that could not be looked up says **Not checked**. No AI is used. |
| Comments in a notebook | Select some words, right-click them and choose **Comment**, or press Ctrl+Alt+M (⌘⌥M on a Mac). The words get a faint underline, and a click on them opens the comment, to reply or to **Resolve** it. **Comments** in the **⋯** menu lists them all, with the resolved ones and those whose words were deleted. They are kept beside the writing: exports, copies, Obsidian and Notion never have them. |
| Sharing a notebook for comments | On a hosted copy, **Share for comments** in the **⋯** menu of a notebook makes a link with which anyone can read that notebook and comment on it, until the day you choose or until you press **Turn off**. They can't change the writing, and they see nothing else: no library, notes, chats, trail, versions or PDFs, and of a figure from a paper only its caption and citation. Your own comments stay private, except your replies to theirs. On your own computer nobody could open a link, so it says so and makes none. |
| Earlier versions of a notebook | **Version history** in the **⋯** menu of a notebook lists what was written before, by date. Pick one to read it, with what changed marked: added words are underlined and removed ones are struck through. **Restore** brings it back, and keeps what you have now as a version first, so that can be undone too. One is kept each time you pause after writing. Older ones are thinned out, to one an hour, then a day, then a week, except those you give a name with **Name this version**. |
| Deleted notebooks | A deleted notebook can be brought back at once with **Undo**, or for 30 days under **Deleted notebooks**, in the **⋯** menu beside the workspace's name when you look at its **Notebooks**. Until then it is in no list, search or answer, and isn't synced. **Delete now** there deletes it for good. |
| A record of how it was written | In the bar of a notebook, or its **⋯** menu when there is less room, **Record of how it was written** makes a document for an advisor or a committee: the passage and the dated note behind each claim, the papers read, and what AI was used for, how often and when. It says what it can't show, such as text written elsewhere and pasted in. Look it over, add how you checked the AI's answers, then copy it or download it for Word. The AI chats don't write text for your paper. |
| Find from a notebook | **Find** (the magnifier beside the writing) works as it does in a paper: type a word and each place that has it is listed as you type, apart for this notebook, your papers, your notes and highlights, and your other notebooks. Click a place to go to it. **Cite** puts a citation with its page after your sentence, **+** puts in the quotation or the note with its citation, and a part of another notebook comes with the citations it has there. When nothing has all the words, and when you type none, it lists passages close to them or to what you are writing. This uses no AI. **Find answers** puts a question to **Ask**, which answers it from your papers and notes with the exact sentences. It looks in the main folder the notebook is under, or in all folders if you choose so. ⌘F (Ctrl+F) in the writing opens find and replace. |
| Ask from a notebook | **Ask** beside the writing answers from the notebook's research: the papers, highlights, notes and notebooks in the main folder it is under and in all the folders inside that. A notebook in no folder has everything you have. It knows which paragraph you are in and which words are selected. Every claim links to its passage, and **Insert** puts the paper's own words, with their link, where you are writing. It finds, connects and questions; it doesn't write text for you or change a notebook. The search before an answer goes by words and uses no AI; the AI is sent the titles of those papers, this notebook, and the passages and parts of other notebooks that share the most words with your question. Nothing is asked until you ask. |
| Take a notebook elsewhere | **Export** in a notebook, with its citations and reference list in the style you chose. **Word** has equations that Word can edit, tables with their captions, figures, your own pictures and linked citations. **LaTeX** is a .zip to upload to Overleaf: `main.tex`, `references.bib`, a `figures` folder, and `\cite` commands with their pages; writing with letters that pdfLaTeX lacks (Chinese, for one) says to pick XeLaTeX. **Markdown** links each citation to its paper and comes as a .zip when there are pictures. **PDF** opens the browser's print window, where you choose Save as PDF. **Copy all** is for Google Docs or Word, with equations as LaTeX, and **References only** is just the list, also as BibTeX or RIS. To take only a part, select it and right-click: with citations, as LaTeX or as Markdown. Files are made in your browser, with no AI and no account elsewhere. |
| Search inside papers | The library's search box also looks through the text of every paper, and your highlights, margin notes and summaries, as you type. Results are whole sentences with their page, grouped by paper; a sentence that defines the term, or gives its abbreviation, is among the first shown. Click one to open the paper there, and go back to find the results as you left them. Words match by their start and however they are hyphenated; put a phrase in quotes. It searches the open folder and status only, and uses no AI. In a nested folder, **Search in** widens it to a folder around that one. Scanned PDFs have no text to search, and the results say how many there are. |
| Overview | The first reader tab: paper details, reading status, the abstract, and the same citation tools as the Cite button. Every section, here and in the Guide and Notes tabs, opens and closes with an arrow, and all but your notes are closed when you open a paper. |
| Code and data | On the Overview tab: the GitHub and GitLab repositories, and the Hugging Face, Zenodo and Kaggle datasets and models, that the paper links to. Each shows the paper's own sentence about it and its page; click it to go there. The authors' own come first, as far as the wording tells, and those only in the references last. **Add link** adds one the paper leaves out, and any can be removed. Read from the PDF, with no AI and no web request, so nothing is found in scans. |
| Paper and code | Below it on the Overview tab. **Match paper to code** reads the paper's own repositories from GitHub or GitLab, then lists, for each section of the paper, the functions and classes that share words with it, with those words, the lines themselves and a link to them at the commit that was read. Select text in the paper and choose **⋯** and **Find in code** to look for a passage, or type a search. The library and every folder have the same search across the code of all their papers, beside what each repository says it is, its languages and its license. A repository is downloaded once and kept in the storage folder; nothing in it is run. Matching goes by words, with no AI, so a match can be wrong and code named differently is missed. |
| Ask with files | Attach up to five PDFs or text/Markdown files to a question in Ask. The assistant can use them but never quotes them as the paper. |
| Your own model | Experimental. **AI model** in Settings switches from Claude to a model in Ollama or LM Studio, or a hosted one, and tests it first. See [Use your own model](#use-your-own-model-experimental). |
| Use from Claude | An MCP server lets Claude Desktop and Claude Code search the library, add papers, leave notes, and write literature reviews, Guides and answers on your own Claude plan, without the app's AI key. See [Use IntuitRead from Claude](#use-intuitread-from-claude). |
| Credits | What the AI does is counted in credits: one is a cent of what the models charge. **Credits** in Settings and the meter in the reader's bar show what percentage of the month's usage is left. On your own computer nothing limits you, so the percentage is of a monthly budget you set; without one Settings shows what you used and the reader's bar shows nothing. Both lead to the credits by day, activity and paper, and the plans. |
| Copy a note or figure | The copy button on a note gives the note alone, or the quote with its citation and page, then your own words marked as **My note**. **Export** on a figure copies it with its caption and citation, or downloads the image. |
| Your notes, your files | Notes are Markdown. `[[Paper title]]` links notes to papers, each paper lists its backlinks, and you can export a paper's notes as a `.md` file, or those of the papers you select as a .zip. **Export** on a folder's page exports the notes on every paper in it, and in the folders inside it, as a .zip for Obsidian or Notion: your summary, highlights and margin notes, and the websites kept there, with each page number linking back to its passage in IntuitRead (while the app is running). In Obsidian, unzip it into your vault. In Notion, type `/zip` on a page and upload it. Links between papers become links between the notes. |
| Obsidian and Notion | Connect once, and your notes on papers and your notebooks stay up to date there by themselves. See [Connect Obsidian or Notion](#connect-obsidian-or-notion). |

### AI runs only when you ask

Adding or opening a paper makes no AI call and costs nothing. The Guide has a
button that writes it (one call), and it is saved after that. Once you have asked something
about a paper, a small model also writes short reading notes on it in the background, which later
answers draw on (two calls, under a cent; not with your own model or a ChatGPT plan).

What needs no AI is still prepared ahead: a paper's authors, year and venue, its PDF, figures and
tables, and downloads of the papers a Guide recommends, so that **Add** is quick.

### What the AI costs

Nearly all the cost of a paper is loading it into Claude and what Claude writes. To keep both down:

- **One model per task.** Reading notes, which you rarely see, go to Haiku
  (`ANTHROPIC_NOTES_MODEL`). Everything you read about a paper goes to Sonnet
  (`ANTHROPIC_READER_MODEL`): one model, because Claude's prompt cache is kept per model (and
  effort) and a second one would pay to load the paper again.
  Literature reviews and the chats about your library and reviews use `ANTHROPIC_MODEL` (Opus).
- **Quick first drafts (off for now).** With `ANTHROPIC_DRAFT_MODEL=claude-haiku-5-5`, Haiku writes the
  first Guide and **Go deeper** has Sonnet write it again, so Sonnet loads a paper only
  when you ask about it or go deeper. What Haiku declines, Sonnet writes. See how Haiku does first:

  ```bash
  docker compose exec backend python -m app.compare_drafts --estimate   # free: says what it costs
  docker compose exec backend python -m app.compare_drafts > drafts.md
  ```

  Both models write the summary and Guide of six real papers, a third checks them against each paper
  without knowing who wrote which, and the report says whether Haiku held up.
- **The paper is loaded once.** Calls made at the same moment wait for the first to load it. While you
  are reading, it is used once more shortly before Claude would forget it (five minutes), which costs
  about a fortieth of loading it again. This stops ten minutes after you leave the page alone.
- **So are the papers of a review or folder you ask about**, for five minutes at a time and up to
  about half an hour after your last question. The conversation so far is read from the cache too.
  To see what share of each feature's prompts came from the cache, and what that saved (free):

  ```bash
  docker compose exec backend python -m app.cache_report
  ```

- **Reviews rate twice, on two models.** Haiku (`ANTHROPIC_SCREEN_MODEL`) rates every abstract, then
  Opus rates the strongest again: 30 of about 90 in a quick review, 60 of 180 in a thorough one. The
  rest are listed with their first ratings, marked **First rating only**, and Opus checks more of them
  when you ask. Set `ANTHROPIC_SCREEN_MODEL` to the same model as `ANTHROPIC_MODEL` to skip the first
  pass and have Opus rate everything.
- **Less is written and resent.** The reading notes are short, and with each question only the last two
  exchanges are sent in full. No part of the paper itself is left out, as quotes must match
  it word for word; only its list of references loses journals, page numbers and further authors.

**When Claude declines.** Claude's safety checks sometimes stop harmless questions, mostly on papers
about security, biology, code-breaking or training language models. Every AI feature then asks another
Claude model by itself, down to one that does not have those checks. The answer then
names the model that wrote it. It can cost more, as the paper has to be loaded again.

**Sums are checked.** The app works out the arithmetic in every chat answer itself, without AI. When a
step is wrong, Claude is asked to put it right before the answer is kept.

**Savings to check.** Ways to spend less or answer better are built behind switches, because each could
change an answer. Eight are on, after a test on real answers: clearer answers, more complete
answers, answers that start at once unless they need a calculation, the
paper saved for five minutes at a time, Think harder on the reading model, themes
grouped by the reading model, and overnight reviews. **AI model**, then **Cost savings to check**, turns
each one on or off and says what to try and what to watch for. `AI_SAVINGS` in `.env` sets which are on
until someone changes them there. To compare ways to answer, with real answers:

```bash
docker compose exec backend python -m app.compare_savings --estimate   # free: says what it costs
docker compose exec backend python -m app.compare_savings --papers 1 > savings-check.html   # a trial
docker compose exec backend python -m app.compare_savings > savings-check.html
```

It asks 13 questions about seven papers, ten of them calculations or derivations (cell sensing, a
randomized algorithm, prime gaps, black holes, networks, an optimizer, quantum correlations). `--all` adds
the 85 of earlier tests, from machine learning and biology to history and literature. The ways it compares are in `backend/app/new_ways.py`
and `ARMS` in `backend/app/compare_savings.py`: now it is more complete answers for calculations too, which
the app does not give yet. The page it writes shows the answer from before beside each new one.
Correctness is graded against the paper; whether a student could follow is graded separately. It stops at
$100 in all (`--limit` changes that), keeps what it has paid for, and goes on from there when you run it
again.

The Credits window, opened from the credits meter, shows what the AI really cost (one credit is a cent), from the tokens every
call used. Prices are in `backend/app/ai/pricing.py`; update them there when Anthropic's or OpenAI's
change. The models that can be chosen are listed in `backend/app/ai/hosted_models.py`.

ChatGPT has the same four jobs: `OPENAI_NOTES_MODEL` and `OPENAI_SCREEN_MODEL` (GPT-6 Luna),
`OPENAI_READER_MODEL` (GPT-6.2 Sol) and `OPENAI_MODEL` (GPT-6.3 Astra, at twice the price of Opus).
OpenAI forgets a paper 30 minutes after its last use.

Out of scope for now: two-way Zotero sync, the mind-map view.

## How it works

- **Backend** (`backend/`): FastAPI, SQLAlchemy (async) and Alembic on PostgreSQL. PDFs are stored on
  disk and their text is extracted per page with pdfium. The AI layer (`app/ai/`) sends the full
  paper text plus the request to Claude (Sonnet, Haiku or Opus, by task) and asks for JSON with the
  explanation and supporting quotes. The paper text sits in a cached prefix, so repeat questions
  on the same paper are cheaper. `app/services/evidence_validator.py` checks every quote against
  the extracted text and attaches its page number.
- **Frontend** (`frontend/`): Next.js and React. pdf.js renders pages with a selectable text layer;
  highlights are stored as page-relative rectangles so they survive zoom. Markdown and LaTeX math
  render with react-markdown and KaTeX.
- **Your own model** (`app/ai/model_choice.py`, `custom_explainer.py`, `model_server.py`): every
  feature calls one `ModelChoice`, which passes it on to Claude, ChatGPT or the reader's model. Ollama is
  spoken to in its own API, because its OpenAI-compatible one can't set the context size; anything
  else in the OpenAI chat completions API.
- **Signing in with ChatGPT** (`app/ai/chatgpt_plan.py`): OAuth with PKCE, back to `/auth/callback` on
  the backend's own port. The tokens stay in the backend and never reach the browser.
- **Demo mode**: with no key, a stand-in explainer quotes the paper's own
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
make check   # ruff, mypy, pytest, eslint, tsc, vitest, next build, the MCP server's and the feedback inbox's checks
```

Tests never call the real API: they use fakes and the demo explainer. To see whether the real
answers are good, choose Claude, ChatGPT or your own model in the app and run:

```bash
docker compose exec backend python -m app.check_ai > ai-check.md
```

It tries every AI feature on *Attention Is All You Need* (about 25 calls, billed to your
key), checks known answers and that every quote is in the paper, and saves all the outputs in
`ai-check.md` for you to read, with what the run cost. To compare models, choose
another one in the app and run it again.

To measure the recommendations in literature reviews, run:

```bash
docker compose exec backend python -m app.check_recommendations > recommendations.md
```

It counts how many papers that experts would expect are found, picked and rated relevant on nine
topics (4 AI calls per topic). `--search-only` checks the search alone and costs nothing.
All nine topics need more searches than OpenAlex allows in a day without a key, so set a free
`OPENALEX_API_KEY` in `.env` first. The check asks OpenAlex before it spends anything on the AI, and
stops if the searches can't be covered.

## Known gaps

- Putting IntuitRead online is prepared but has not been done yet: see [docs/hosting.md](docs/hosting.md)
  for how, what it costs and what is still missing. Don't expose the ordinary `docker compose up` to
  the internet.
- Scanned PDFs without a text layer only work with the snip tool.
- A highlight that spans two pages is saved on the first page only.
