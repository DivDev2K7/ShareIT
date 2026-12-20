# Deploying ShareIt (Free Hosting)

Architecture:
- **Render** (free Docker web service, Singapore): serves both the React app and Fastify API from one origin, running migrations on startup.
- **Neon** (free Postgres, Singapore): stores accounts, transfers, and download events.
- **Upstash** (free Redis, Singapore): stores sessions, vault access tokens, and rate limits.
- **Tigris** (free S3-compatible bucket): stores encrypted blobs via pre-signed URLs.
- **GitHub Actions** (`cleanup.yml`): runs `apps/worker/worker.py --once` at `:17` and `:47` past each hour.

## 1. First-Time Setup

1. **Neon (Postgres)**
   - Create a project in **Singapore** (without adding a card).
   - Copy the **direct** (non-pooled) TLS `DATABASE_URL`. (The app manages its own pool, and the Python worker's prepared statements can fail behind a pooler.)

2. **Upstash (Redis)**
   - Create a Redis database in **Singapore** (without adding a card).
   - Copy the TLS `rediss://...` `REDIS_URL`.

3. **Tigris (Bucket)**
   - Create a private bucket (without adding a card), with **Soft Delete** and **snapshots** turned **off** so deleted files do not remain.
   - Create an access key (`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`) scoped to **only** this bucket.

4. **GitHub Actions (Cleanup Worker)**
   - Push the project to your GitHub repository.
   - In **Settings → Secrets and variables → Actions**, add:
     - `DATABASE_URL` (Neon direct connection string), `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION` (`auto`), `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
   - Note: GitHub automatically disables scheduled workflows in public repositories after **60 days** without repository activity. To re-enable, open **Actions → Cleanup Worker → Enable workflow**.

5. **Render (Web Service)**
   - Create a Blueprint from your GitHub repo using `render.yaml` (`plan: free`, `region: singapore`). `SIGNING_SECRET` is generated automatically (`generateValue: true`).
   - Enter the remaining `sync: false` secrets in the Render dashboard, using a temporary placeholder for `APP_ORIGIN` (such as `https://example.com`) on the first deploy:
     - `DATABASE_URL` (Neon direct connection string), `REDIS_URL`, `APP_ORIGIN`, `S3_ENDPOINT`, `S3_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
   - Once the service exists, copy its real `https://<your-service>.onrender.com` URL (with **no trailing slash**), set `APP_ORIGIN` to it in the Render dashboard, and redeploy.
   - `TRUST_PROXY_HOPS` is `3` for Render (measured: with 1 or 2 the API sees a changing proxy address). To re-check, send several requests to `/api/auth/login`: `x-ratelimit-remaining` must fall by one each time, also with a faked `X-Forwarded-For`.

6. **Configure Bucket CORS & Lifecycle**
   - In **Git Bash**, read your keys without saving them to shell history, run `deploy/setup-bucket.sh` with your real Render URL, then unset them:
     ```bash
     read -rsp "AWS_ACCESS_KEY_ID: " AWS_ACCESS_KEY_ID; echo
     read -rsp "AWS_SECRET_ACCESS_KEY: " AWS_SECRET_ACCESS_KEY; echo
     export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
     bash deploy/setup-bucket.sh <bucket> <s3_endpoint> https://<your-service>.onrender.com
     unset AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY
     ```

7. **Run Cleanup Once by Hand**
   - Open GitHub **Actions → Cleanup Worker → Run workflow** to verify the cleanup job succeeds.

## 2. Deploy & Roll Back

- **Deploy:** Push to the branch connected to Render (or trigger **Manual Deploy → Deploy latest commit** in Render).
- **Roll back:** In the Render dashboard, open **Deploys**, select the previous working deploy, and click **Rollback to this deploy**.

## 3. Logs & Free Usage

- **API / Web logs:** Render dashboard → **Logs** (logs route patterns, never URLs or secrets).
- **Cleanup worker logs:** GitHub repository → **Actions → Cleanup Worker**.
- **Free tier usage:** Check Neon (100 compute-hours / 1 GB), Upstash (500k commands/month), Tigris (5 GB / 10k writes / 100k reads), and Render (750 hours / 5 GB egress).

## 4. Take Everything Down

1. Delete the web service in Render.
2. Delete the bucket (and access key) in Tigris.
3. Delete the Redis database in Upstash.
4. Delete the project in Neon.
5. Disable or remove `.github/workflows/cleanup.yml` in GitHub.
