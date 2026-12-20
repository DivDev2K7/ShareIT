# ShareIt

[![CI](https://github.com/DivDev2K7/ShareIT/actions/workflows/ci.yml/badge.svg)](https://github.com/DivDev2K7/ShareIT/actions/workflows/ci.yml)

**Send files that disappear when you say so.** Files are encrypted in your browser before upload, shared by link, and destroyed after a time limit or a number of downloads.

### [Open the live site →](https://shareit-yylv.onrender.com)

The site runs on a free server that sleeps when idle, so the first visit can take about a minute.

[![ShareIt landing page](docs/landing.png)](https://shareit-yylv.onrender.com)

## Features

- **Encrypted in the browser:** the server never receives the key, the files in readable form, or their names.
- **Self-destructing links:** set any time limit from 1 minute to 7 days, and any download limit from 1 to 100.
- **Optional passkey:** an extra secret the receiver must enter before anything is shown.
- **Up to 100 MB per transfer:** several files are packed into one zip.
- **History and analytics:** see your transfers, delete them early, and count uploads and downloads.

## Try It

1. Open the site, add a file, and set the download limit to **1** under **Options**.
2. Press **Transfer** and create an account when asked.
3. Open the link in a private window and download the file.
4. Open the link again: the file is no longer available.

## How It Works

```mermaid
flowchart LR
    A["Sender's browser<br/>encrypts the file"] -- "encrypted file" --> S[("Tigris<br/>private storage")]
    A -- "encrypted name, limits" --> API["Fastify API<br/>on Render"]
    API --- DB[("Neon Postgres<br/>Upstash Redis")]
    S -- "encrypted file" --> B["Receiver's browser<br/>decrypts the file"]
    API -- "60-second download link" --> B
    A -. "link with the key, shared by the sender" .-> B
    W["Python cleanup worker<br/>on GitHub Actions"] -- "deletes expired files" --> S
```

## Languages Used

| Language | Job | Where |
|---|---|---|
| TypeScript (with React) | Website and API | `apps/web`, `apps/api`, `packages/shared` |
| Python | Cleanup worker that destroys expired files | `apps/worker` |
| SQL | Database migrations, atomic download count, analytics | `apps/api/drizzle`, API queries |
| HTML and CSS | Page shell, theme, background artwork | `apps/web` |
| YAML | Render & GitHub Actions deployment config | `render.yaml`, `.github/workflows` |
| Bash | Bucket CORS and lifecycle setup | `deploy/setup-bucket.sh` |
| Dockerfile | Container images | `Dockerfile`, `apps/worker` |

## How Encryption Works

- When sending files, the browser generates a random 256-bit **AES-GCM** key (`crypto.subtle`).
- Multiple files are packed into `shareit-files.zip` (level 0) in the browser before encryption.
- Both the file payload and the file metadata (name, size, type, count) are encrypted with the same key.
- The key is placed in the URL fragment (`/vault/<token>#<key>`). Browsers never send the `#fragment` to the server, so the server never sees your files or file names.
- If you add a passkey, it is verified on the server using **Argon2id** before any transfer metadata is returned.

## Local Setup

You need Node.js 26 and Docker.

```bash
cp .env.example .env
npm install
docker compose up -d --wait
npm run db:migrate
npm run dev
```

Open `http://localhost:5173`. Run all tests (API, web, and Python worker) with:

```bash
npm test
```

To host your own copy, follow the [deployment guide](deploy/README.md).

## Honest Limits

- **60-second signed URL reuse:** Once a download is granted, the pre-signed URL is valid for 60 seconds and could be fetched more than once during that window.
- **Broken downloads count:** A download is counted atomically when the signed URL is issued; an interrupted download still uses one of the remaining downloads.
- **No password reset:** Accounts have no email verification or password reset. If you lose your password, your account cannot be recovered.
- **File names only on the original device:** File names and keys for your upload history are stored in `localStorage` on the browser that uploaded them. On another device, history shows `"Encrypted file"`.
- **Web server trust:** As with any web app, whoever controls the web server could ship altered JavaScript.
- **Slow first visit:** On free hosting, the web service sleeps after 15 minutes of inactivity and can take about a minute to wake up.
- **Cleanup delay:** Expired links stop working at once. The encrypted file itself is removed by a job scheduled every 30 minutes, which GitHub may start late.
