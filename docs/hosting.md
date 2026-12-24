# Putting IntuitRead online

Not done yet. Everything here is ready to use, but it needs a server, a domain and a decision to
spend money on both. The copy on your own computer stays as it is, whichever you choose.

## What it is

One server runs four containers (`docker-compose.production.yml`): Caddy, which answers at
`https://DOMAIN` and gets the certificate, the web app, the API and the database. Only Caddy can be
reached from outside. The app and the API share one address, so signing in works everywhere.

The API has to stay a single process: answers being written, literature reviews in progress and the
limits on sign-in tries are kept in its memory. That is enough for a first group of users. More than
one server needs PDFs in object storage and that state in the database first.

## What it costs

Prices as published in December 2026, before tax. The server needs 4 GB of memory, mostly to build
the app.

| Host | Server | A month |
|---|---|---|
| [DigitalOcean](https://www.digitalocean.com/pricing/droplets) | 4 GB, 2 CPUs, 80 GB disk, in the USA | $24, or $31.20 with daily backups |
| [Hetzner](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/) | CX33, 8 GB, in Germany or Finland | $9.99 plus an IPv4 address; slower to reach from the USA |
| [Railway](https://docs.railway.com/pricing/plans) | Billed by use: $10 per GB of memory, $20 per CPU, $0.15 per GB of disk | from $20 (Pro); needs its own setup in place of this one |

On top of that: a domain (about $10 to $20 a year), an email service for invitations and forgotten
passwords (many have a free tier; without one you pass links on by hand), and the AI. The AI costs
the most, and it runs on your key: a person can cost up to the amount in the table below.

## Limits

A hosted copy limits the AI by plan. There are no payments yet, so everyone starts on Free and
`set_plan` changes it. On your own computer nothing is limited.

| Plan | New papers a month | Most the AI can cost a month |
|---|---|---|
| Free | 5 | $0.75 |
| Plus | 30 | $5.25 |
| Pro | 66 | $11.55 |
| Max | 175 | $30.63 |
| Enterprise | 100 | $17.50 |

A call already running when the limit is reached is finished, so someone can go a little over. Set a
monthly spending limit with Anthropic or OpenAI too, as the last safeguard.

## Setting it up

1. Make a server with Ubuntu, [install Docker](https://docs.docker.com/engine/install/ubuntu/), and
   let only ports 22, 80 and 443 through its firewall.
2. Point the domain's A record at the server.
3. Clone the repository there and write `.env` (it is never committed):

   ```bash
   DOMAIN=read.example.org
   POSTGRES_PASSWORD=   # openssl rand -hex 32
   ANTHROPIC_API_KEY=
   SIGN_UPS=invited
   SMTP_HOST=
   SMTP_USERNAME=
   SMTP_PASSWORD=
   MAIL_FROM=IntuitRead <hello@example.org>
   ```

4. Start it, and invite yourself:

   ```bash
   alias prod='docker compose -f docker-compose.production.yml'
   prod up -d --build
   prod exec backend python -m app.invite you@example.org
   prod exec backend python -m app.set_plan you@example.org pro   # after making the account
   ```

The API refuses to start when a setting would leave it open, and says which one. To update: `git
pull`, then `prod up -d --build`. The database is brought up to date when the API starts.

## Backups

`scripts/backup.sh /backups` saves the database and the PDFs. Run it every night with cron and copy
the folder somewhere else. To put one back on a fresh server:

```bash
prod up -d database backend
prod exec -T database pg_restore -U intuitread -d intuitread --clean --if-exists < database.dump
prod exec -T backend tar -C /data/pdfs -xz < files.tar.gz
prod restart backend
```

## Still missing before opening it to everyone

- Payments, and plans that follow from them.
- Terms of use and a privacy policy, including what is sent to the AI provider, and a way to report
  papers that shouldn't be there.
- Checking that an email address belongs to whoever signs up with it. Keep `SIGN_UPS=invited` until
  then: an invitation reaches only its address.
- A limit on how much disk one person can fill.
- Moving a library from your own computer to the hosted copy.
- ChatGPT plan sign-in works only on people's own computers, under OpenAI's rules.
