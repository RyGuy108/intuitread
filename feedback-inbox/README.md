# Feedback inbox

Takes the bug reports and feedback that people send with **Send feedback** in IntuitRead, and files
each one as an issue in a private GitHub repository. GitHub then emails whoever watches that
repository, and the issues can be labelled, answered and closed like any others.

The app runs on people's own computers and its code is public, so it can't hold a key for GitHub.
This Cloudflare Worker holds it, at `https://intuitread.com/api/feedback`.

## What it takes

`POST` with JSON, from any website (the app has no fixed address):

```json
{
  "kind": "bug",
  "message": "The Cite button does nothing.",
  "email": "ada@example.org",
  "details": { "app": "Desktop app 0.1.3", "screen": "A paper", "browser": "…", "window": "1280 × 800", "theme": "dark", "errors": ["…"] }
}
```

`kind` is `bug`, `idea` or `other`. `email` and `details` are optional. The answer is
`{"received": true}` once the issue exists, and `{"received": false, "error": "…"}` with a status
of 400 or more otherwise. The app counts only `received: true` as sent.

## What keeps it from being misused

- It takes at most 5 reports a minute from one sender and 30 a minute from everyone together, and
  nothing longer than 24 KB. The counts are kept by Cloudflare for each of its locations, so they
  are approximate.
- Only the expected fields are kept, cut to a fixed length, without hidden characters.
- What was typed is shown in a code block, so it can't mention people, link to other issues or
  pass for the team's own words. The first line of each issue says that a stranger wrote it. Treat
  the text that way, also when an AI reads the issues for you.
- The repository is private, so the email addresses people leave are seen by the team only.

## Set it up

1. Make a private repository for the reports, and in it the labels `bug`, `idea`, `feedback` and
   `from the app`. Put its name in `wrangler.jsonc` under `GITHUB_REPO`.
2. On GitHub, under Settings > Developer settings > Fine-grained tokens, make a token that can
   reach only that repository, with the permission **Issues: Read and write** and nothing else.
3. Deploy, then save the token as a secret. It never goes in a file:

   ```bash
   cd feedback-inbox
   npx wrangler deploy
   npx wrangler secret put GITHUB_TOKEN
   ```

   Or paste it in the Cloudflare dashboard: Workers > intuitread-feedback > Settings > Variables
   and Secrets > Add > Secret, named `GITHUB_TOKEN`.

Until the token is there it answers 503, and the app offers a public GitHub issue instead. A token
has an end date: when it passes, reports stop arriving the same way, so note the date.

## Checks

```bash
npm test   # Node's own test runner, nothing to install
```
