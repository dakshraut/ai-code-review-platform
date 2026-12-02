import { GoogleGenerativeAI } from "@google/generative-ai";
import { z } from "zod";
import { getSafeErrorDetails, logger, sanitizeLogText } from "../utils/logger.js";

const MAX_TRANSIENT_RETRIES = 3;
const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 8000;

export const reviewOutputSchema = z.object({
  summary: z.string().min(1),
  comments: z.array(z.object({
    path: z.string().min(1),
    line: z.number().int().positive(),
    body: z.string().min(1),
  })).max(50),
});

export type ReviewOutput = z.infer<typeof reviewOutputSchema>;

function getHttpStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("status" in error)) {
    return undefined;
  }

  const status = error.status;
  if (typeof status === "number") return status;
  if (typeof status === "string" && /^\d{3}$/.test(status)) {
    return Number(status);
  }
  return undefined;
}

function isRetryableError(error: unknown): boolean {
  const status = getHttpStatus(error);
  if (status !== undefined) {
    return status === 429 || status === 500 || status === 503;
  }

  const message = error instanceof Error ? error.message : "";
  return /fetch failed|error fetching from|network|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i.test(message);
}

function isServiceUnavailable(error: unknown): boolean {
  return getHttpStatus(error) === 503;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export class ReviewService {
  constructor(
    private readonly apiKey: string,
    private readonly modelName: string,
    private readonly fallbackModelName: string,
  ) {}

  async reviewDiff(diff: string): Promise<ReviewOutput> {
    if (diff.length > 100_000) {
      logger.warn({ diffBytes: Buffer.byteLength(diff, "utf8") }, "Skipping oversized pull request diff");
      return { summary: "Diff skipped because it exceeded the size limit.", comments: [] };
    }
    if (/^(?:diff --git|Binary files)/m.test(diff) && /Binary files/m.test(diff)) {
      logger.warn("Skipping pull request diff containing binary files");
      return { summary: "Diff skipped because it contained binary files.", comments: [] };
    }
    if (/(^|\n)diff --git a\/(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|.*\.(?:png|jpg|jpeg|gif|pdf))/m.test(diff)) {
      logger.warn("Skipping pull request diff containing lockfiles or binary files");
      return { summary: "Diff skipped because it contained lockfiles or binary files.", comments: [] };
    }

    try {
      return await this.generateReview(diff, this.modelName, MAX_TRANSIENT_RETRIES, true);
    } catch (primaryError: unknown) {
      if (!isServiceUnavailable(primaryError) || this.modelName === this.fallbackModelName) {
        throw primaryError;
      }

      logger.warn(
        {
          primaryModel: this.modelName,
          fallbackModel: this.fallbackModelName,
        },
        "Primary Gemini model remained unavailable; trying fallback model once",
      );
      return this.generateReview(diff, this.fallbackModelName, 0, false);
    }
  }

  private async generateReview(
    diff: string,
    modelName: string,
    maxRetries: number,
    retryInvalidOutput: boolean,
  ): Promise<ReviewOutput> {
    for (let validationAttempt = 0; validationAttempt < (retryInvalidOutput ? 2 : 1); validationAttempt += 1) {
      const text = await this.generateResponseWithRetry(diff, modelName, maxRetries);

      try {
        const json = JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, ""));
        const review = reviewOutputSchema.parse(json);
        logger.info(
          {
            model: modelName,
            attempt: validationAttempt + 1,
            findingCount: review.comments.length,
          },
          "Gemini review output validated",
        );
        return review;
      } catch (error: unknown) {
        const details = getSafeErrorDetails(error);
        logger.error(
          {
            model: modelName,
            attempt: validationAttempt + 1,
            status: details.status,
            message: details.message,
          },
          "Gemini response validation failed",
        );
        if (validationAttempt + 1 >= (retryInvalidOutput ? 2 : 1)) {
          throw error;
        }
      }
    }

    throw new Error(`Gemini model ${modelName} returned no valid review`);
  }

  private async generateResponseWithRetry(
    diff: string,
    modelName: string,
    maxRetries: number,
  ): Promise<string> {
    const model = new GoogleGenerativeAI(this.apiKey).getGenerativeModel({ model: modelName });
    const prompt =
      "Review this GitHub pull request diff. Return only valid JSON with keys summary and comments. " +
      "Each comment has path, positive integer line, and body. Focus on bugs and security issues.\n\n" +
      diff;

    for (let retry = 0; ; retry += 1) {
      try {
        logger.info(
          {
            model: modelName,
            attempt: retry + 1,
            diffBytes: Buffer.byteLength(diff, "utf8"),
          },
          "Sending pull request diff to Gemini",
        );
        const result = await model.generateContent(prompt);
        const text = result.response.text();
        const sanitizedResponse = sanitizeLogText(text);
        logger.info(
          {
            model: modelName,
            attempt: retry + 1,
            response: sanitizedResponse.slice(0, 1000),
            responseTruncated: sanitizedResponse.length > 1000,
          },
          "Gemini raw response",
        );
        return text;
      } catch (error: unknown) {
        const details = getSafeErrorDetails(error);
        const canRetry = isRetryableError(error) && retry < maxRetries;
        logger.error(
          {
            model: modelName,
            attempt: retry + 1,
            status: details.status,
            message: details.message,
            retrying: canRetry,
          },
          "Gemini request failed",
        );
        if (!canRetry) {
          throw error;
        }

        const exponentialDelay = Math.min(BASE_BACKOFF_MS * (2 ** retry), MAX_BACKOFF_MS);
        const jitter = Math.floor(Math.random() * BASE_BACKOFF_MS);
        const delayMs = exponentialDelay + jitter;
        logger.warn(
          { model: modelName, retry: retry + 1, delayMs },
          "Retrying Gemini request after transient failure",
        );
        await wait(delayMs);
      }
    }
  }
}
