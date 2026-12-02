import express from "express";
import { createWebhookRouter } from "./routes/webhook.js";
import { healthRouter } from "./routes/health.js";
import type { PullRequestReviewQueue } from "./queues/review.queue.js";

export function createApp(
  webhookSecret: string,
  queue: Pick<PullRequestReviewQueue, "enqueue">,
) {
  const app = express();
  app.use(healthRouter);
  app.use(express.raw({ type: "application/json", limit: "2mb" }));
  app.use(createWebhookRouter(webhookSecret, queue));
  return app;
}
