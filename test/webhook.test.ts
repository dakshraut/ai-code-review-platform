import { createHmac } from "node:crypto";
import express from "express";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewJob } from "../src/queues/review.queue.js";

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  error: vi.fn(),
}));

vi.mock("../src/utils/logger.js", () => ({
  logger: loggerMocks,
}));

import { createWebhookRouter, verifyGitHubSignature } from "../src/routes/webhook.js";
import { logger } from "../src/utils/logger.js";

describe("verifyGitHubSignature", () => {
  it("accepts a matching signature", () => {
    const body = Buffer.from("{\"number\":1}");
    const secret = "test-secret";
    const digest = createHmac("sha256", secret).update(body).digest("hex");

    expect(verifyGitHubSignature(body, `sha256=${digest}`, secret)).toBe(true);
  });

  it("rejects a mismatched signature", () => {
    expect(verifyGitHubSignature(Buffer.from("{}"), "sha256=bad", "test-secret")).toBe(false);
  });
});

describe("GitHub webhook route", () => {
  const secret = "test-webhook-secret";
  const headSha = "a".repeat(40);
  const enqueue = vi.fn<(job: ReviewJob) => Promise<void>>();

  beforeEach(() => {
    enqueue.mockReset().mockResolvedValue(undefined);
    loggerMocks.info.mockReset();
    loggerMocks.error.mockReset();
  });

  it("queues the head commit and logs after enqueue succeeds", async () => {
    const app = express();
    app.use(express.raw({ type: "application/json" }));
    app.use(createWebhookRouter(secret, { enqueue }));

    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const listeningServer = app.listen(0, () => resolve(listeningServer));
    });
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected an internet socket address");
    }

    const body = Buffer.from(JSON.stringify({
      action: "synchronize",
      installation: { id: 7 },
      repository: { full_name: "owner/repo" },
      number: 23,
      pull_request: { head: { sha: headSha } },
    }));
    const signature = createHmac("sha256", secret).update(body).digest("hex");

    try {
      const response = await fetch(`http://127.0.0.1:${address.port}/webhooks/github`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": `sha256=${signature}`,
        },
        body,
      });

      expect(response.status).toBe(200);
      expect(enqueue).toHaveBeenCalledWith({
        repository: "owner/repo",
        pullRequestNumber: 23,
        installationId: 7,
        headSha,
      });
      await vi.waitFor(() => {
        expect(logger.info).toHaveBeenCalledWith(
          expect.objectContaining({
            repository: "owner/repo",
            pullRequestNumber: 23,
            headSha,
          }),
          "Webhook received, job queued",
        );
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    }
  });
});
