import express from "express";
import { loadEnv } from "./config/env.js";
import { healthRouter } from "./routes/health.js";
import { createWebhookRouter } from "./routes/webhook.js";
import { PullRequestReviewQueue } from "./queues/review.queue.js";
import { GitHubService } from "./services/github.service.js";
import { ReviewService } from "./services/review.service.js";
import { createReviewWorker } from "./workers/review.worker.js";
import { getSafeErrorDetails, logger } from "./utils/logger.js";

const env = loadEnv();
const app = express();

const queue = new PullRequestReviewQueue(env.REDIS_URL);
const githubService = new GitHubService(env.GITHUB_APP_ID, env.GITHUB_PRIVATE_KEY_BASE64);
const reviewService = new ReviewService(
  env.GEMINI_API_KEY,
  env.GEMINI_MODEL,
  env.GEMINI_FALLBACK_MODEL,
);

app.use(healthRouter);
app.use(express.raw({ type: "application/json", limit: "2mb" }));
app.use(createWebhookRouter(env.GITHUB_WEBHOOK_SECRET, queue));

const worker = createReviewWorker(env.REDIS_URL, githubService, reviewService);

worker.on("failed", (job, error) => {
  const details = getSafeErrorDetails(error);
  logger.error(
    {
      jobId: job?.id,
      status: details.status,
      message: details.message,
    },
    "Pull request review job failed",
  );
});

const server = app.listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "Server listening");
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "Shutting down");
  await worker.close();
  await queue.close();
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  });
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
