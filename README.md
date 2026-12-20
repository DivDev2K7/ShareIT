# ShareIt

Temporary, browser-encrypted file transfer. Files are encrypted in the sender's browser before upload, shared by link, and automatically destroyed after a time limit or a download cap.

## Languages Used

| Language | Job | Where |
|---|---|---|
| TypeScript (with React) | Website and API | `apps/web`, `apps/api`, `packages/shared` |
| Python | Cleanup worker that destroys expired files | `apps/worker` |
| SQL | Database migrations, atomic download count, analytics | `apps/api/drizzle`, API queries |
| HTML and CSS | Page shell, theme, background artwork | `apps/web` |
| HCL / YAML | Render & GitHub Actions deployment config | `render.yaml`, `.github/workflows` |
| Bash | Bucket CORS and lifecycle setup | `deploy/setup-bucket.sh` |
| Dockerfile | Container images | `Dockerfile`, `apps/worker` |

## Local Setup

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

## How Encryption Works

- When sending files, the browser generates a random 256-bit **AES-GCM** key (`crypto.subtle`).
- Multiple files are packed into `shareit-files.zip` (level 0) in the browser before encryption.
- Both the file payload and the file metadata (name, size, type, count) are encrypted with the same key.
- The key is placed in the URL fragment (`/vault/<token>#<key>`). Browsers never send the `#fragment` to the server, so the server never sees your files or file names.
- If you add a passkey, it is verified on the server using **Argon2id** before any transfer metadata is returned.

## Honest Limits

- **60-second signed URL reuse:** Once a download is granted, the pre-signed URL is valid for 60 seconds and could be fetched more than once during that window.
- **Broken downloads count:** A download is counted atomically when the signed URL is issued; an interrupted download still uses one of the remaining downloads.
- **No password reset:** Accounts have no email verification or password reset. If you lose your password, your account cannot be recovered.
- **File names only on the original device:** File names and keys for your upload history are stored in `localStorage` on the browser that uploaded them. On another device, history shows `"Encrypted file"`.
- **Web server trust:** As with any web app, whoever controls the web server could ship altered JavaScript.
- **Slow first visit:** On free hosting, the web service sleeps after 15 minutes of inactivity and can take about a minute to wake up.
- **Cleanup delay:** Expired or deleted files are removed from bucket storage by the scheduled cleanup job within about 30 minutes.
