import { Queue } from "bullmq";
import type { ConnectionOptions } from "bullmq";
import { z } from "zod";

export const reviewJobSchema = z.object({
  repository: z.string().min(1),
  pullRequestNumber: z.number().int().positive(),
  installationId: z.number().int().positive(),
  headSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
});

export type ReviewJob = z.infer<typeof reviewJobSchema>;

export class PullRequestReviewQueue {
  private readonly queue: Queue<ReviewJob>;

  constructor(redisUrl: string) {
    const connection: ConnectionOptions = { url: redisUrl };
    this.queue = new Queue<ReviewJob>("pull-request-reviews", { connection });
  }

  async enqueue(job: ReviewJob): Promise<void> {
    const parsed = reviewJobSchema.parse(job);
    await this.queue.add("review", parsed, {
      jobId: `${parsed.repository.replace("/", "-")}-${parsed.pullRequestNumber}-${parsed.headSha}`,
      attempts: 5,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: true,
      removeOnFail: 100,
    });
  }

  async close(): Promise<void> {
    await this.queue.close();
  }
}
