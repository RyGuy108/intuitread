# The app for Mac, Windows and Linux

`desktop/` is an Electron app around the same backend and frontend that Docker runs.

| Part | What it does |
| --- | --- |
| `scripts/stage.mjs` | Puts a Python with the backend and the MCP server, and the built website, into `stage/`. |
| `src/servers.ts` | Starts both, and starts them again should they stop. |
| `src/front.ts` | The one address the pages have, `http://127.0.0.1:21737`. It passes requests on to the two, and refuses those that do not carry the secret of this launch, so no website or other program reaches the library that way. |
| `src/window.ts` | Windows, links that open in the browser, and saving what was typed when a window is closed. |
| `src/docker.ts`, `backend/app/from_docker.py` | Bring over the library of the Docker version, which is only read. |
| `backend/app/desktop.py` | The backend for one person, with SQLite. Checks, backs up and updates the library first. |

The library is a folder: `~/Library/Application Support/IntuitRead/library` on a Mac,
`%LOCALAPPDATA%\IntuitRead\library` on Windows and `~/.config/IntuitRead/library` on Linux. Beside it,
`server.log` says what went wrong. `settings.txt` inside it takes the same names as `.env`.

## Links

Links to the app from outside it, as in exported notes or from Claude, start with
`https://intuitread.com/open#`, followed by the page, such as `/papers/<id>`. That page of the website opens
`intuitread://open/papers/<id>`, which the installers give to the app, and offers the download to those who
don't have it. `src/links.ts` says which pages a link may lead to. An AppImage is known to the system only
when a program such as AppImageLauncher has put it in the menu. A link only names something in
one's own library, so it shows nobody else anything. What others can open is a team's folder, for its
members, and a notebook that its owner has shared for comments, both on a hosted copy.

## Separate windows

A page opens a paper or notebook in a window of its own with `window.open(path, name, "popup,width=…,height=…")`.

- The name is the same each time for the same thing: `paper-<id>` or `notebook-<id>`. If that window is
  open, it comes to the front. It stays as it is when the path is the same, and goes there when it is not.
- The name `main` brings the library's window forward. Only a path other than `/` is loaded there.
- `window.open` answers `null` in the app, although the window opened. Pages know the app by
  `IntuitRead/` in the user agent. Windows talk to each other through a `BroadcastChannel`.
- The app remembers the size and place of each window, on any screen, and opens them again after it was
  quit. PDFs opened with the app go to the library's window. **View > Keep Window on Top** is for one window.

## The look of the window

There is no title bar and no menu bar. The bar at the top of each page is the top of the window and moves
it; `frontend/src/app/desktop.css` leaves room there for the window's own buttons. A new page needs a bar
that is named there too, and a test looks for anything that ends up under the buttons. On Windows and Linux
the menu opens from the button beside "IntuitRead", which asks for the window name `app-menu`, or with Alt.

A PDF of a notebook is made by the app itself, which asks where to put it: the page lays it out in a frame
named `save-pdf` and asks for the window name `save-pdf-now` (`frontend/src/lib/print.ts`).

## Work on it

You need Node 22 and [uv](https://docs.astral.sh/uv/).

```bash
cd desktop
npm ci
npm run stage     # again after a change to the backend or the frontend
npm start
npm test          # on Linux without a screen: xvfb-run -a npm test
npm run package   # the installer for this computer, in release/
```

An app runs only on the kind of computer it was made on. The **Desktop** workflow makes all of them,
installs each one, uses it, and updates the version that is out to it, with a paper and a note in the
library (`e2e/update.spec.ts`).

## Release a version

1. Change `version` in `desktop/package.json` (`npm version 0.2.0 --no-git-tag-version`) and describe
   what is new in `desktop/RELEASE_NOTES.md`.
2. Merge it into `main`. The workflow makes and tests the apps, then releases them. A version that is
   out is never changed.
3. If a step failed, nothing is out. Merge the fix, then start the Desktop workflow by hand on `main`
   (**Actions > Desktop > Run workflow**).

Installed apps look for a new release once a day. A library that a newer version has opened can't be
opened by an older one; the copy from before the update is in its `backups` folder.

## Sign the apps

Until these are set, people have to confirm that they want to open the app. They go in the
repository's **Settings > Secrets and variables > Actions**; the next release uses them.

**Mac**, with an [Apple Developer Program](https://developer.apple.com/programs/enroll/) membership:

| Secret | What it is |
| --- | --- |
| `MAC_CERTIFICATE` | A **Developer ID Application** certificate exported as a .p12 file, in base64: `base64 -i certificate.p12` |
| `MAC_CERTIFICATE_PASSWORD` | The password of that file |
| `APPLE_API_KEY` | The text of the .p8 key from App Store Connect, **Users and Access > Integrations** |
| `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | The two ids shown beside it |

**Windows**, with [Azure Artifact Signing](https://learn.microsoft.com/windows/apps/package-and-deploy/code-signing-options):

| Name | Kind | What it is |
| --- | --- | --- |
| `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | Secrets | An app registration that may sign with the account |
| `AZURE_SIGNING_ACCOUNT`, `AZURE_SIGNING_PROFILE`, `AZURE_SIGNING_ENDPOINT`, `AZURE_SIGNING_PUBLISHER` | Variables | The signing account, its certificate profile, its address, and the name on the certificate |

Signing has not been tried yet, because there are no certificates. With a signed app, Macs could also
update themselves, which needs a .zip beside each .dmg and a change in `src/updates.ts`.
