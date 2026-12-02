import type { Request, Response, Router } from "express";
import { Router as createRouter } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { PullRequestReviewQueue, ReviewJob } from "../queues/review.queue.js";
import { getSafeErrorDetails, logger } from "../utils/logger.js";

const pullRequestPayloadSchema = z.object({
  action: z.enum(["opened", "synchronize"]),
  installation: z.object({ id: z.number().int().positive() }).optional(),
  repository: z.object({
    full_name: z.string().min(1),
  }),
  number: z.number().int().positive(),
  pull_request: z.object({
    head: z.object({
      sha: z.string().regex(/^[a-f0-9]{40,64}$/i),
    }),
  }),
});

export function verifyGitHubSignature(
  rawBody: Buffer,
  signature: string | undefined,
  secret: string,
): boolean {
  if (!signature?.startsWith("sha256=")) return false;

  const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
  const expected = Buffer.from(`sha256=${digest}`, "utf8");
  const actual = Buffer.from(signature, "utf8");

  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function createWebhookRouter(
  webhookSecret: string,
  queue: Pick<PullRequestReviewQueue, "enqueue">,
): Router {
  const router = createRouter();

  router.post(
    "/webhooks/github",
    (request: Request, response: Response) => {
      const rawBody = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.alloc(0);
      const signature = request.header("x-hub-signature-256");

      if (!verifyGitHubSignature(rawBody, signature, webhookSecret)) {
        response.status(401).json({ error: "Invalid webhook signature" });
        return;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(rawBody.toString("utf8"));
      } catch {
        response.status(400).json({ error: "Invalid JSON payload" });
        return;
      }

      const parsed = pullRequestPayloadSchema.safeParse(payload);
      if (!parsed.success) {
        response.status(400).json({ error: "Invalid pull request payload" });
        return;
      }

      if (!parsed.data.installation) {
        response.status(400).json({ error: "Missing GitHub installation" });
        return;
      }

      const reviewJob: ReviewJob = {
        repository: parsed.data.repository.full_name,
        pullRequestNumber: parsed.data.number,
        installationId: parsed.data.installation.id,
        headSha: parsed.data.pull_request.head.sha,
      };

      void queue.enqueue(reviewJob).then(() => {
        logger.info(
          {
            repository: reviewJob.repository,
            pullRequestNumber: reviewJob.pullRequestNumber,
            headSha: reviewJob.headSha,
          },
          "Webhook received, job queued",
        );
      }).catch((error: unknown) => {
        const details = getSafeErrorDetails(error);
        logger.error(
          { status: details.status, message: details.message },
          "Failed to enqueue pull request review",
        );
      });

      response.status(200).json({ accepted: true });
    },
  );

  return router;
}
