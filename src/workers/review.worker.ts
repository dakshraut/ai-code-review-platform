import { Worker } from "bullmq";
import type { ConnectionOptions } from "bullmq";
import { performance } from "node:perf_hooks";
import { logger } from "../utils/logger.js";
import { reviewJobSchema, type ReviewJob } from "../queues/review.queue.js";
import { GitHubService } from "../services/github.service.js";
import { ReviewService } from "../services/review.service.js";

export function createReviewWorker(
  redisUrl: string,
  githubService: GitHubService,
  reviewService: ReviewService,
): Worker<ReviewJob> {
  const connection: ConnectionOptions = { url: redisUrl };
  return new Worker<ReviewJob>(
    "pull-request-reviews",
    async (job) => {
      const startedAt = performance.now();
      const parsed = reviewJobSchema.parse(job.data);
      const [owner = "", repo = ""] = parsed.repository.split("/", 2);

      if (!owner || !repo) {
        throw new Error(`Invalid repository name: ${parsed.repository}`);
      }

      const diff = await githubService.fetchPullRequestDiff({
        owner,
        repo,
        pullRequestNumber: parsed.pullRequestNumber,
        installationId: parsed.installationId,
      });
      const fileCount = diff.match(/^diff --git /gm)?.length ?? 0;
      logger.info(
        {
          repository: parsed.repository,
          pullRequestNumber: parsed.pullRequestNumber,
          fileCount,
          diffBytes: Buffer.byteLength(diff, "utf8"),
        },
        "Fetched pull request diff",
      );
      const review = await reviewService.reviewDiff(diff);
      await githubService.postReview(
        {
          owner,
          repo,
          pullRequestNumber: parsed.pullRequestNumber,
          installationId: parsed.installationId,
          headSha: parsed.headSha,
        },
        review.comments,
        review.summary,
      );
      logger.info(
        {
          repository: parsed.repository,
          pullRequestNumber: parsed.pullRequestNumber,
          findingCount: review.comments.length,
          durationMs: Math.round(performance.now() - startedAt),
        },
        "Pull request review completed",
      );
    },
    {
      connection,
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 100 },
    },
  );
}
