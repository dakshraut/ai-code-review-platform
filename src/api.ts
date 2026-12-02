import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { PullRequestReviewQueue } from "./queues/review.queue.js";
import { getSafeErrorDetails, logger } from "./utils/logger.js";

const env = loadEnv();
const queue = new PullRequestReviewQueue(env.REDIS_URL);
const server = createApp(env.GITHUB_WEBHOOK_SECRET, queue).listen(env.PORT, () => {
  logger.info({ port: env.PORT }, "API server listening");
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, "Shutting down API");
  try {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  } finally {
    await queue.close();
  }
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void shutdown(signal).catch((error: unknown) => {
      const details = getSafeErrorDetails(error);
      logger.error(
        { status: details.status, message: details.message },
        "API shutdown failed",
      );
      process.exitCode = 1;
    });
  });
}
