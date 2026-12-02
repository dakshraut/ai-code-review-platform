import { loadEnv } from "./config/env.js";
import { ReviewService } from "./services/review.service.js";
import { GitHubService } from "./services/github.service.js";
import { createReviewWorker } from "./workers/review.worker.js";
import { getSafeErrorDetails, logger } from "./utils/logger.js";

const env = loadEnv();
const githubService = new GitHubService(env.GITHUB_APP_ID, env.GITHUB_PRIVATE_KEY_BASE64);
const reviewService = new ReviewService(
  env.GEMINI_API_KEY,
  env.GEMINI_MODEL,
  env.GEMINI_FALLBACK_MODEL,
);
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

logger.info("Review worker started");

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    logger.info({ signal }, "Shutting down review worker");
    void worker.close().catch((error: unknown) => {
      const details = getSafeErrorDetails(error);
      logger.error(
        { status: details.status, message: details.message },
        "Review worker shutdown failed",
      );
      process.exitCode = 1;
    });
  });
}
