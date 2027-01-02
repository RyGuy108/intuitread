# Putting IntuitRead online

Not done yet. The plan is a server at Hetzner. Everything here is ready to use, but it needs that
server and a domain. The copy on your own computer stays as it is, whichever you choose.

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
the most, and it runs on your key: a person can cost up to the amount in the table below, and everyone
on Free together up to $100 a month (see [Bots and the Free plan](#bots-and-the-free-plan)).

## Limits

A hosted copy limits the AI by plan. There are no payments yet, so everyone starts on Free and
`set_plan` changes it. On your own computer nothing is limited. People see their use in credits, never
in dollars; one credit is one cent of what the AI costs you.

| Plan | New papers a month | Credits a month | Which cost you at most |
|---|---|---|---|
| Free | 5 | 200 | $2.00 |
| Plus | 28 | 800 | $8.00 |
| Pro | 140 | 4,000 | $40.00 |
| Team Plus, for each person who uses AI | 35 | 1,000 | $10.00 |
| Team Pro, for each person who uses AI | 150 | 4,500 | $45.00 |

Accounts put on Max before it was dropped keep its 175 papers and 4,800 credits ($48).
`set_plan` calls Team Plus `team_plus` and Team Pro `team`.

Extra credits are used once the plan's are gone, also for papers beyond the plan's, and stay until they
are used. To give them in the app, put your address in `.env`, and that of anyone who helps you:

```bash
ADMIN_EMAILS=you@example.org,helper@example.org
```

After `docker compose -f docker-compose.production.yml up -d`, those accounts have **Give credits** in
Settings: find someone by email or name, then add credits or take some back. It lists who gave what. The
address has to be confirmed, with the code that is emailed when an account is made or with Google, so
it needs the [mail settings](#checking-email-addresses). On the server the same is done with:

```bash
docker compose -f docker-compose.production.yml exec backend python -m app.add_credits you@example.org 100
```

New accounts get 20 extra credits for each of three first steps: adding a paper, marking a passage and
writing 50 words in a notebook. That is at most $0.60 for an account. Anyone can get these, so they count
towards what Free may cost altogether when they are given; once that is reached they wait. A mailbox gets
each only once, also after its account is deleted.

On a paid plan the credits and papers start again each month on the day the account left Free, or on
the last day of a shorter month. That is also the day to charge on, so nobody gets two months' credits
for one payment. Changing between paid plans keeps that day and what was used. Put someone who
cancels on Free only once the month they paid for is over: going from Free to a paid plan starts a new
month. Free starts again on the 1st, a team on a team plan on its owner's day, and accounts put on a
plan before this was added keep the 1st.

`set_plan` with `trial` gives someone a free month of Plus, with all of its papers and credits, so it can
cost you $8. After a month they are on Free again by themselves, unless you put them on a paid
plan, which starts a new month. Each mailbox gets one trial, and none after a paid plan: a
hash of the address is kept when the account is deleted. Trials don't count towards what Free may
cost altogether. People can't start one themselves until there are payments: without a card, every
made-up account would get one.

On Team Plus and Team Pro, only members who use AI count and are to be paid for; an owner ticks **Uses AI** for them
in the team's popup, and whoever joins starts without it. The rest are in the team for free, and any AI they
use is on their own plan, so most count towards what Free may cost altogether. Someone who is switched off or
leaves keeps counting until the plan's month ends, with what they used, so one place can't be passed around
for more credits. Once there are payments, charge for everyone who was switched on during the month. Free
members still cost you storage (their own copies of PDFs) and email.

Every plan has every feature. On Free, the AI stops as soon as the credits run out, even partway
through an answer or a review; what a review had finished by then is kept.
On the other plans, an answer that has begun is finished, so someone can go a little over. Work left
for the night is only stopped before it is sent. Set a monthly spending limit with Anthropic or
OpenAI too, as the last safeguard.

## Shared notebooks

A link from **Share for comments** opens one notebook to anyone who has it, without an account. Only a
hash of it is kept, and it stands after the `#` of the address, so it is in no log. What a visitor is
sent is made from a list of what may be seen (`app/services/notebook_sharing.py`): anything new in a
notebook stays hidden until it is added there. From one network come at most 10 comments in 10 minutes
and 30 wrong links, and a notebook takes 100 comments an hour from visitors. These limits are kept in
memory too.

## Setting it up

1. Make a server with Ubuntu 24.04. At Hetzner: a new project, **Add server**, a location in Germany
   or Finland, Ubuntu 24.04, the CX33, with a public IPv4 address. Turn on Backups if you want
   Hetzner to keep copies of the whole server too.
2. Where you bought the domain, add an **A record** with the server's IPv4 address. Wait until
   `ping read.example.org` shows that address.
3. Open the server's console as root and run:

   ```bash
   bash <(curl -fsSL https://raw.githubusercontent.com/RyGuy108/intuitread/main/scripts/install.sh)
   ```

   It asks for the domain, your email address and an Anthropic API key, sets up Docker, a firewall and
   a backup every night, starts the app, and prints the link that makes your account. Running it again
   updates the app.
4. After making the account, put it on a plan. In `/opt/intuitread` on the server:

   ```bash
   docker compose -f docker-compose.production.yml exec backend python -m app.set_plan you@example.org pro
   ```

### Doing it by hand

1. [Install Docker](https://docs.docker.com/engine/install/ubuntu/), and let only ports 22, 80 and
   443 through the firewall.
2. Clone the repository and write `.env` (it is never committed). The mail settings can be added
   later in the same file:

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

3. Start it, and invite yourself:

   ```bash
   alias prod='docker compose -f docker-compose.production.yml'
   prod up -d --build
   prod exec backend python -m app.invite you@example.org
   prod exec backend python -m app.set_plan you@example.org pro   # after making the account
   ```

The API refuses to start when a setting would leave it open, and says which one. To update: `git
pull`, `prod pull --ignore-buildable`, `prod build --pull`, then `prod up -d`. The two in the middle also
bring the security fixes of the web server and the database, so do this every month. The database is brought up to date when the API starts.

## Sign in with Google

"Continue with Google" appears once IntuitRead has the two keys Google gives an app. It is free. In the
[Google Auth Platform](https://console.cloud.google.com/auth/overview):

1. Press **Get started**: the name IntuitRead, your email address, and **External** as the audience, so
   that any Google account can sign in.
2. Under **Clients**, create a client of the type **Web application**. Under **Authorized redirect
   URIs** add the address of your copy, exactly:

   - on a server: `https://read.example.org/api/v1/account/google/answer`, with your domain
   - on your own computer: `http://localhost:8000/api/v1/account/google/answer`

3. Put the client ID and the client secret in `.env`, next to `docker-compose.yml` on your computer or
   in `/opt/intuitread` on the server. They never go into the repository or a chat.

   ```bash
   GOOGLE_CLIENT_ID=
   GOOGLE_CLIENT_SECRET=
   ```

4. Start IntuitRead again: `docker compose up -d`, or `prod up -d` on the server.
5. Under **Audience**, press **Publish app**. Until then only the test users listed there can sign in.

IntuitRead asks Google only for a name and an email address, and keeps no access to the account. Someone
who has an account with the same address and a password connects Google in Account settings, unless
the address was checked and Google runs it, as with Gmail; then Google opens it directly.

## Checking email addresses

With a mail server set (`SMTP_HOST`), a new account starts with a 6-digit code sent to its address, and
so does a change of address. An invitation needs no code, as it was sent to the address already. The API
doesn't start with `SIGN_UPS=open` and no mail server.

## Bots and the Free plan

One Free account can cost $2 a month, so the danger is someone with a thousand of them. On a hosted
copy:

- **All of Free together can cost $100 a month, and $20 of it in a day.** Then the AI stops for Free
  until the next day or month, and paid plans go on. This holds however the accounts were made. Answers
  being written at that moment are finished, so it can go a little over. The days are in UTC.
- **One mailbox makes one Free account.** `ada+2@` and Gmail's `a.d.a@` count as `ada@`, throwaway
  addresses are refused, and an account that is deleted and made again keeps what it had used.
- **One network makes 30 new accounts a day.** A campus can share one address, so this is not lower.
  It starts again when the API restarts.
- An answer that someone starts and leaves is counted too, by an estimate.
- The API doesn't start with a model whose price it doesn't know, as its cost would not count.

People you invite with `app.invite` skip the mailbox and network limits. Change the numbers in `.env`
(`0` pauses the AI on Free), then `prod up -d`:

```bash
FREE_MONTHLY_BUDGET_USD=100
FREE_DAILY_BUDGET_USD=20
SIGN_UPS_PER_NETWORK=30
```

To see what Free has cost and how many accounts are new:

```bash
prod exec backend python -m app.free_use
```

**A check for bots**, Cloudflare Turnstile, is off until it has its keys. Turn it on before setting
`SIGN_UPS=open`. In the [Cloudflare dashboard](https://dash.cloudflare.com/?to=/:account/turnstile), add a
widget of the type Managed with your domain as its hostname, and put its two keys in `.env`:

```bash
TURNSTILE_SITE_KEY=
TURNSTILE_SECRET_KEY=
```

Someone who owns a domain can still make as many mailboxes as they like, slowly. The monthly limit is
what stops them.

## API keys of teams

Owners of a team on Team Plus or Team Pro can add API keys of their own under the team's settings. The plan's
credits are used first. Then the keys pay, one after another as each runs out of credit. They have to
be for the company whose AI answers on this copy, Claude or ChatGPT.

Keys are saved encrypted with `TEAM_KEYS_SECRET`, which the install script makes and puts in `.env`.
Nobody can read one back, and backups don't have the secret, so keep a copy of `.env` somewhere safe
too. With another secret than before, teams have to add their keys again. Without one, they can't add any.

## Room for papers

On a hosted copy one person can store 5 GB of papers, about 2,500 of the usual size. Past that they
are asked to delete some. PDFs they passed on to a team count for them too, and so do papers the
AI assistant deleted before it was taken out of the app, until their 30 days for Undo are over. Whatever anyone has left, nobody can add
papers once the disk has less than 2 GB free, so that the database can go on. Change the limit in
`.env` with `STORAGE_PER_PERSON_GB`, then `prod up -d`. Only PDFs are counted, not text such as notes.

## Backups

`scripts/backup.sh /backups` saves the database and the PDFs. The install script runs it every night
and keeps two weeks in `/var/backups/intuitread`. Copy that folder somewhere else too. To put one back on a fresh server:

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
- Moving a library from your own computer to the hosted copy.
- ChatGPT plan sign-in works only on people's own computers, under OpenAI's rules.
