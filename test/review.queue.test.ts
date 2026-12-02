import { beforeEach, describe, expect, it, vi } from "vitest";

const add = vi.fn();

vi.mock("bullmq", () => ({
  Queue: class {
    add = add;
    close = vi.fn();
  },
}));

import { PullRequestReviewQueue } from "../src/queues/review.queue.js";

describe("PullRequestReviewQueue", () => {
  beforeEach(() => {
    add.mockReset().mockResolvedValue(undefined);
  });

  it("uses a stable job id per commit and a new id for each new commit", async () => {
    const queue = new PullRequestReviewQueue("redis://localhost:6379");
    const firstCommit = "a".repeat(40);
    const nextCommit = "b".repeat(40);
    const job = {
      repository: "owner/repo",
      pullRequestNumber: 23,
      installationId: 7,
      headSha: firstCommit,
    };

    await queue.enqueue(job);
    await queue.enqueue(job);
    await queue.enqueue({ ...job, headSha: nextCommit });

    expect(add).toHaveBeenNthCalledWith(
      1,
      "review",
      job,
      expect.objectContaining({ jobId: `owner-repo-23-${firstCommit}` }),
    );
    expect(add).toHaveBeenNthCalledWith(
      2,
      "review",
      job,
      expect.objectContaining({ jobId: `owner-repo-23-${firstCommit}` }),
    );
    expect(add).toHaveBeenNthCalledWith(
      3,
      "review",
      { ...job, headSha: nextCommit },
      expect.objectContaining({ jobId: `owner-repo-23-${nextCommit}` }),
    );
  });
});
