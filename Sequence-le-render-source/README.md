# Sequence.le

Sequence.le is a daily sequence puzzle with three rounds and a score out of 15. The app uses Node.js 24 and SQLite. It has no package dependencies and needs no AI model or API key.

## Play locally

From this directory, run one of the following with Node.js 24 installed.

```sh
npm run demo    # Starts with three sample days, beginning today
npm start       # Uses your scheduled puzzles
```

Open [the local game](http://127.0.0.1:3000). The demo uses `data/demo.sqlite` and the main app uses `data/sequence.sqlite`. You can override either with `DATABASE_PATH`. Running the demo twice preserves any existing puzzles for those dates.

On Windows, you can also run `Start-Demo.cmd` from this directory. It uses an installed Node.js or the copy bundled with Codex on this computer. Leave the terminal open while you play.

To try the puzzle editor in the demo, sign up first, then run `Start-Demo.cmd grant YOUR_USERNAME` from a second terminal. Reload the game and select **Admin** to set up your authenticator.

## Scoring and accounts

One clue is visible in each round to start. Guess once per clue or pass. A correct guess on the first, second or third clue earns **5, 3 or 1 point**, respectively. A pass or wrong guess after the third clue ends the round with **0 points**. After the round closes, players can see the answer and its explanation. Complete all three rounds to copy a spoiler-free emoji result. A shared result shows correct guesses in green, wrong guesses in red, passes in yellow and unused attempts in white.

The server compares the full normalized guess with the answer and any aliases. It ignores case and accents, removes apostrophes, treats other punctuation as word separators and collapses whitespace. It uses exact matches after normalization. Add aliases for initials, abbreviations, alternate spellings or numbers written as words.

Guests can play and share. Creating an account saves guest progress. Signing in to an existing account imports a guest day when the account has no progress for that date. Account history persists across devices. Accounts use a username and password. This version has no email recovery or password reset screen.

## Schedule puzzles

1. Create your player account on the site.
2. In the terminal, from the app directory, grant access to that username with `npm run admin -- grant YOUR_USERNAME`. On Docker use `docker exec sequence-le node manage.mjs grant YOUR_USERNAME`.
3. Reload the site and select **Admin**. Complete authenticator setup the first time. Open a date and enter three clues, an answer, any aliases and an optional explanation for each difficulty.
4. Check **Publish on this date** and save. Leave it unchecked to save a draft. The puzzle opens at midnight in the configured game timezone, which defaults to Australia/Sydney.

You can edit upcoming puzzles and today's puzzle until the first recorded move. That lock keeps the clues and scores consistent for everyone playing. The editor lists the next 60 scheduled dates and lets you open any date directly. Use `npm run admin -- revoke YOUR_USERNAME` to remove admin access.

## Admin two-factor authentication

1. Sign in as an admin, select **Admin**, then confirm your Sequence.le password.
2. In your authenticator app, add an account using a **setup key**. Use a label like “Sequence.le local” or “Sequence.le live” and select time-based codes. Enter the setup key shown by Sequence.le.
3. Enter the six-digit code in Sequence.le and select **Enable 2FA**. Setup expires after five minutes. Later admin sign-ins require both the password and an authenticator code. If you sign out and back in immediately, wait for the app to show a new code.

Regular player sign-ins still use a username and password. Verified admin sessions last eight hours. If you lose the authenticator, run `node manage.mjs reset-mfa YOUR_USERNAME` from a trusted terminal on the host. For the Windows demo, use `Start-Demo.cmd reset-mfa YOUR_USERNAME`. This signs out that account, removes the old authenticator, and requires a new enrollment before editing puzzles.

## Host on Render

For a first public beta, use one paid Render web service with a small persistent disk. Render gives the game an HTTPS address that you can share without buying a domain. The disk keeps players, scores and puzzles across restarts. Check [Render pricing](https://render.com/pricing) before choosing a plan.

1. Put the contents of the `sequence-le` folder into a private GitHub repository you own. Include the application files and `.gitignore`. Keep the local `data/` folder and all keys out of the repository.
2. In Render, choose **New → Web Service** and connect the repository. Choose **Node**, a region near your players, and the smallest paid web service plan. If your repository has `sequence-le` as a subfolder, set **Root Directory** to `sequence-le`.
3. Use `node --version` for the build command and `node server.mjs` for the start command. Set the health check path to `/healthz`. In **Advanced**, add a 1 GB persistent disk mounted at `/opt/render/project/src/storage`. Leave the service at one instance.
4. Add the environment variables below and deploy. Render provides the initial HTTPS origin automatically. When you add your own domain, set `PUBLIC_ORIGIN` to that exact HTTPS address.

| Variable | Value |
| --- | --- |
| `NODE_VERSION` | `24.x` |
| `NODE_ENV` | `production` |
| `HOST` | `0.0.0.0` |
| `DATABASE_PATH` | `/opt/render/project/src/storage/sequence.sqlite` |
| `PUZZLE_TIMEZONE` | `Australia/Sydney` |
| `ADMIN_MFA_KEY` | A new random 64-character hexadecimal value |

Generate `ADMIN_MFA_KEY` on a machine you trust with the command below. Put the result directly in the host’s environment settings and keep a copy in your password manager. This encrypts stored authenticator keys. Keep the same value across deploys. If it’s lost, reset and re-enroll the admins from the host terminal.

```sh
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

5. Open the live URL and create your admin account there. Local demo accounts and puzzles are separate. Open the Render service’s **Shell** tab and run `node manage.mjs grant YOUR_USERNAME`. Reload the live game, click **Admin**, complete 2FA, and publish a few puzzles.
6. Before sharing the URL, verify a guest can play, a player can sign up and sign back in, and the admin editor requires an authenticator code on a fresh sign-in. Redeploy once and confirm those accounts and puzzles are still there. Keep a separate SQLite backup and verify that you can restore it.

Render references include [web service setup](https://render.com/docs/web-services), [Node versions](https://render.com/docs/node-version), [persistent disks](https://render.com/docs/disks), [environment settings](https://render.com/docs/configure-environment-variables), and [dashboard shell access](https://render.com/docs/ssh).

## Deploy

Run one app instance on a host with a persistent local disk. On a Linux server with Node.js 24, point your domain's DNS at the host, then set these environment variables in your service manager. Give the service user write access to the database directory.

```dotenv
NODE_ENV=production
PUBLIC_ORIGIN=https://play.example.com
PUZZLE_TIMEZONE=Australia/Sydney
DATABASE_PATH=/var/lib/sequence-le/sequence.sqlite
HOST=127.0.0.1
PORT=3000
TRUST_PROXY_IP=127.0.0.1
ADMIN_MFA_KEY=REPLACE_WITH_64_RANDOM_HEX_CHARACTERS
```

Use `node server.mjs` as the service command and serve it through an HTTPS reverse proxy. For example, configure Caddy with your domain and leave port 3000 accessible only to the proxy.

```caddyfile
play.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Set `TRUST_PROXY_IP` to the actual address of your trusted nearest proxy, which must set or append the actual client address to `X-Forwarded-For`. Leave it unset to rate-limit by the direct connection address. Use `/healthz` for a basic health check. For HTTPS and DNS setup, see [Caddy's reverse proxy guide](https://caddyserver.com/docs/quick-starts/reverse-proxy#https-from-client-to-proxy).

### Docker

The included Dockerfile packages the same service. On the host, keep the container behind the reverse proxy and keep the database volume when replacing the container.

```sh
docker build -t sequence-le .
docker volume create sequence-le-data
docker run -d --name sequence-le --restart unless-stopped -p 127.0.0.1:3000:3000 -e PUBLIC_ORIGIN=https://play.example.com -e PUZZLE_TIMEZONE=Australia/Sydney -e ADMIN_MFA_KEY -v sequence-le-data:/app/data sequence-le
```

Set `ADMIN_MFA_KEY` in the shell environment before running the container. If using proxy-based rate limiting in Docker, set `TRUST_PROXY_IP` to the proxy address as seen from inside the container. See [Docker's volume guide](https://docs.docker.com/engine/storage/volumes/) for storage options.

### Backups and operation

Use SQLite's online backup facilities or stop the app to take a consistent backup of the database directory. Protect backups the way you protect the database. The database contains answers, password hashes and the player history. Start with an empty production database and schedule a few puzzle days before sharing your domain.
