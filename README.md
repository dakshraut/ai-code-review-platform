# AI Code Review Platform

An asynchronous service that reviews GitHub pull request diffs with Gemini and publishes findings as inline comments and a summary on the pull request.

## Architecture flow

```text
GitHub pull_request webhook (opened / synchronize)
  -> Express receives the raw request body
  -> HMAC-SHA256 signature is verified
  -> Zod validates the payload
  -> BullMQ queues a job and the API responds
  -> Worker fetches the PR diff with Octokit
  -> Gemini reviews the diff and returns Zod-validated JSON
  -> Worker posts inline PR comments and a summary
     (failed inline findings are included in the summary comment)
```

For local development, Smee forwards GitHub's webhook delivery to the local API.

## Tech stack

- Node.js 20+, TypeScript (strict mode), Express
- BullMQ and Redis for asynchronous jobs
- Octokit for GitHub App authentication, diff retrieval, and comments
- Google Generative AI SDK (Gemini) for code review
- Zod for environment, webhook, job, and model-output validation
- Pino for structured logs
- Docker multi-stage build and Docker Compose
- Vitest for tests

## Setup

### 1. Create and install a GitHub App

1. In GitHub, go to **Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Set the webhook URL. For local testing, use the Smee URL from the next section; for a deployed service, use its public HTTPS URL ending in `/webhooks/github`.
3. Set a webhook secret and subscribe to the **Pull request** event.
4. Grant repository permissions needed to read pull requests and post pull request comments (typically **Pull requests: Read and write**). Install the app on the repository to review.
5. Save the App ID and generate/download a private key.

### 2. Configure environment variables

Copy the example file and edit it with your own values:

```powershell
Copy-Item .env.example .env
```

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `PORT` | No | `3000` | API port |
| `REDIS_URL` | No | `redis://localhost:6379` | Redis URL for local development; Compose overrides it to `redis://redis:6379` |
| `GITHUB_APP_ID` | Yes | — | GitHub App ID |
| `GITHUB_PRIVATE_KEY_BASE64` | Yes | — | Base64-encoded contents of the GitHub App PEM private key |
| `GITHUB_WEBHOOK_SECRET` | Yes | — | The same secret configured in the GitHub App |
| `GEMINI_API_KEY` | Yes | — | Google AI API key |
| `GEMINI_MODEL` | No | `gemini-3.8-flash` | Primary model |
| `GEMINI_FALLBACK_MODEL` | No | `gemini-2.5-flash` | Fallback model used after repeated primary-model 503 responses |

Encode the PEM private key as a single-line Base64 value. In PowerShell:

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("C:\path\to\github-app-private-key.pem"))
```

Put the command output in `.env` as `GITHUB_PRIVATE_KEY_BASE64`. Do not commit `.env` or paste credentials into source files.

### 3. Run with Docker Compose

With `.env` configured, build and start the API, worker, and Redis:

```bash
docker compose up --build
```

The API is available at `http://localhost:3000`; check it at `http://localhost:3000/health`. Compose passes secrets to the containers at runtime from `.env`; the `.dockerignore` keeps `.env`, PEM files, `node_modules`, and `dist` out of the build context.

To run in the background, use `docker compose up --build -d`. View service logs with:

```bash
docker compose logs -f api worker
```

Stop the services with:

```bash
docker compose down
```

### 4. Test webhooks locally with Smee

1. Create a channel at [smee.io](https://smee.io/) and copy its channel URL.
2. Install the Smee client if it is not already available:

   ```bash
   npm install --global smee-client
   ```

3. Start the app with Docker Compose, then run this in another terminal:

   ```bash
   smee --url https://smee.io/YOUR_CHANNEL --target http://localhost:3000/webhooks/github
   ```

4. Set the GitHub App's webhook URL to the Smee channel URL (not the local target URL), and ensure its webhook secret matches `GITHUB_WEBHOOK_SECRET` in `.env`.
5. Open a pull request or push a commit to an existing pull request. The app handles `opened` and `synchronize` actions. Check the API/worker logs and the pull request for the summary and inline comments.

### Run locally without Docker

Start Redis separately, for example with `docker compose up -d redis`, then run:

```bash
npm install
npm run dev
```

The dev command loads `.env` and starts the API and worker together. Node.js 20.6 or newer is required.

## Reliability

- **Webhook verification:** The API verifies `X-Hub-Signature-256` against the raw request body with HMAC-SHA256 and a constant-time comparison before accepting the payload.
- **Idempotent job IDs:** Jobs use `owner-repo-prNumber-headSha`. Duplicate deliveries for the same commit are deduplicated while that job remains in BullMQ; a new head commit gets a distinct job ID. Completed jobs are removed, so a later manual redelivery can be processed again.
- **Queue retries:** BullMQ retries failed jobs up to five attempts with exponential backoff starting at one second.
- **Gemini retries and fallback:** The review service retries 429, 500, 503, and network failures up to three times with exponential backoff and jitter. It does not retry 400/404 responses. If the primary model still returns 503 after retries, it tries the configured fallback model once. Remaining failures are logged and thrown so BullMQ can retry the job.
- **Posting findings:** Inline comments are posted individually. A failed inline post is logged and its finding is included in one PR summary comment. Summary-post failures are logged and fail the job rather than being silently ignored.

## Screenshot

>![Bot flags a hardcoded password](docs/demo1.png)

>![Bot flags card data in logs](docs/demo2.png)

## Useful commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start API and worker with watch mode |
| `npm run build` | Compile TypeScript |
| `npm run typecheck` | Run TypeScript checks |
| `npm run lint` | Run ESLint |
| `npm test` | Run Vitest tests |
