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
   - Copy the pooled/TLS `DATABASE_URL`.

2. **Upstash (Redis)**
   - Create a Redis database in **Singapore** (without adding a card).
   - Copy the TLS `rediss://...` `REDIS_URL`.

3. **Tigris (Bucket)**
   - Create a private bucket (without adding a card), with **Soft Delete** and **snapshots** turned **off** so deleted files do not remain.
   - Create an access key (`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`) scoped to **only** this bucket.
   - Configure CORS and the 9-day safety-net expiration rule using `deploy/setup-bucket.sh`:
     ```bash
     AWS_ACCESS_KEY_ID=... AWS_SECRET_ACCESS_KEY=... \
       bash deploy/setup-bucket.sh <bucket> <s3_endpoint> https://<your-render-url>
     ```

4. **Render (Web Service)**
   - Create a Blueprint or Docker Web Service from your GitHub repo using `render.yaml` (`plan: free`, `region: singapore`).
   - Set all `sync: false` secrets in the Render dashboard:
     - `DATABASE_URL`, `REDIS_URL`, `APP_ORIGIN` (`https://<your-service>.onrender.com`), `SIGNING_SECRET` (random 32+ chars), `S3_ENDPOINT`, `S3_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
   - Verify `TRUST_PROXY_HOPS` against the actual `X-Forwarded-For` hops arriving at Render.

5. **GitHub Actions (Cleanup Worker)**
   - In your GitHub repository **Settings → Secrets and variables → Actions**, add:
     - `DATABASE_URL`, `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION` (`auto`), `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`.
   - Note: GitHub automatically disables scheduled workflows in public repositories after **60 days** without repository activity. To re-enable, open **Actions → Cleanup Worker → Enable workflow**.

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
