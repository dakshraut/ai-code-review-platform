# AI Code Review Platform

An asynchronous GitHub pull request reviewer built with Express, BullMQ, Redis, Octokit, and Gemini.

## Setup

1. Copy `.env.example` to `.env` and provide the GitHub App and Gemini credentials.
2. Run `npm install`.
3. Start the API, worker, and Redis with `docker compose up --build`, or run `npm run dev` after starting Redis separately.

The development command loads `.env` automatically. Node.js 20.6 or newer is required for this command.

## Scripts

- `npm run dev` - start the Express server and worker with hot reload
- `npm run typecheck` - validate TypeScript types
- `npm run build` - compile the project
- `npm run lint` - run ESLint
- `npm test` - run Vitest tests

## Endpoint

`POST /webhooks/github` accepts GitHub pull request webhooks for `opened` and `synchronize` actions.

Verify the service:

```bash
curl http://localhost:3000/health
```
