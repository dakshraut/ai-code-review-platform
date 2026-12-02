import { beforeEach, describe, expect, it, vi } from "vitest";

const generateContent = vi.fn();
const getGenerativeModel = vi.fn((options: { model: string }) => ({
  model: options.model,
  generateContent,
}));
const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@google/generative-ai", () => ({
  GoogleGenerativeAI: class {
    getGenerativeModel(options: { model: string }) {
      return getGenerativeModel(options);
    }
  },
}));

vi.mock("../src/utils/logger.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/logger.js")>();
  return { ...actual, logger: loggerMocks };
});

import { ReviewService, reviewOutputSchema } from "../src/services/review.service.js";

function httpError(status: number): Error & { status: number } {
  return Object.assign(new Error(`Gemini returned ${status}`), { status });
}

function validGeminiResponse() {
  return {
    response: {
      text: () => JSON.stringify({
        summary: "Review complete",
        comments: [],
      }),
    },
  };
}

describe("ReviewService", () => {
  beforeEach(() => {
    vi.useRealTimers();
    generateContent.mockReset();
    getGenerativeModel.mockClear();
    loggerMocks.info.mockReset();
    loggerMocks.warn.mockReset();
    loggerMocks.error.mockReset();
  });

  it("returns validated Gemini JSON", async () => {
    const token = `ghp_${"a".repeat(36)}`;
    generateContent.mockResolvedValue({
      response: {
        text: () => JSON.stringify({
          summary: "Looks good",
          comments: [{ path: "src/index.ts", line: 12, body: "Add a guard" }],
          access_token: token,
          unused: "x".repeat(1100),
        }),
      },
    });

    const result = await new ReviewService("test-key", "gemini-test-flash", "gemini-fallback-test")
      .reviewDiff("diff --git a/src/index.ts b/src/index.ts");

    expect(reviewOutputSchema.parse(result).comments).toHaveLength(1);
    expect(getGenerativeModel.mock.calls.at(-1)?.[0]).toEqual({ model: "gemini-test-flash" });
    const rawResponseLog = loggerMocks.info.mock.calls.find(
      ([, message]) => message === "Gemini raw response",
    );
    expect(rawResponseLog).toBeDefined();
    expect(rawResponseLog?.[0].response).toHaveLength(1000);
    expect(rawResponseLog?.[0].response).not.toContain(token);
    expect(rawResponseLog?.[0].responseTruncated).toBe(true);
    expect(loggerMocks.info).toHaveBeenCalledWith(
      expect.objectContaining({
        diffBytes: Buffer.byteLength("diff --git a/src/index.ts b/src/index.ts", "utf8"),
        model: "gemini-test-flash",
      }),
      "Sending pull request diff to Gemini",
    );
    expect(loggerMocks.info).toHaveBeenCalledWith(
      { attempt: 1, findingCount: 1, model: "gemini-test-flash" },
      "Gemini review output validated",
    );
  });

  it("retries 429 responses with exponential backoff and jitter", async () => {
    vi.useFakeTimers();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    generateContent
      .mockRejectedValueOnce(httpError(429))
      .mockResolvedValueOnce(validGeminiResponse());

    try {
      const reviewPromise = new ReviewService(
        "test-key",
        "gemini-test-flash",
        "gemini-fallback-test",
      ).reviewDiff("diff --git a/a.ts b/a.ts");
      await vi.runAllTimersAsync();
      const review = await reviewPromise;

      expect(review.summary).toBe("Review complete");
      expect(generateContent).toHaveBeenCalledTimes(2);
      expect(loggerMocks.warn).toHaveBeenCalledWith(
        { model: "gemini-test-flash", retry: 1, delayMs: 1500 },
        "Retrying Gemini request after transient failure",
      );
    } finally {
      randomSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("retries network errors", async () => {
    vi.useFakeTimers();
    generateContent
      .mockRejectedValueOnce(new Error("fetch failed"))
      .mockResolvedValueOnce(validGeminiResponse());

    try {
      const reviewPromise = new ReviewService(
        "test-key",
        "gemini-test-flash",
        "gemini-fallback-test",
      ).reviewDiff("diff --git a/a.ts b/a.ts");
      await vi.runAllTimersAsync();

      await expect(reviewPromise).resolves.toMatchObject({ summary: "Review complete" });
      expect(generateContent).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the fallback model after the primary exhausts 503 retries", async () => {
    vi.useFakeTimers();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    generateContent
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockRejectedValueOnce(httpError(503))
      .mockResolvedValueOnce(validGeminiResponse());

    try {
      const reviewPromise = new ReviewService(
        "test-key",
        "gemini-primary-test",
        "gemini-fallback-test",
      ).reviewDiff("diff --git a/a.ts b/a.ts");
      await vi.runAllTimersAsync();
      const review = await reviewPromise;

      expect(review.summary).toBe("Review complete");
      expect(generateContent).toHaveBeenCalledTimes(5);
      expect(getGenerativeModel.mock.calls.map(([options]) => options.model)).toEqual([
        "gemini-primary-test",
        "gemini-fallback-test",
      ]);
      expect(loggerMocks.info).toHaveBeenCalledWith(
        { model: "gemini-fallback-test", attempt: 1, findingCount: 0 },
        "Gemini review output validated",
      );
      const retryDelays = loggerMocks.warn.mock.calls
        .filter(([, message]) => message === "Retrying Gemini request after transient failure")
        .map(([fields]) => fields.delayMs);
      expect(retryDelays).toEqual([1500, 2500, 4500]);
    } finally {
      randomSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("does not retry or use the fallback for 400 or 404 responses", async () => {
    const service = new ReviewService(
      "test-key",
      "gemini-primary-test",
      "gemini-fallback-test",
    );

    for (const status of [400, 404]) {
      generateContent.mockReset().mockRejectedValueOnce(httpError(status));
      getGenerativeModel.mockClear();

      await expect(service.reviewDiff("diff --git a/a.ts b/a.ts"))
        .rejects.toThrow(`Gemini returned ${status}`);
      expect(generateContent).toHaveBeenCalledTimes(1);
      expect(getGenerativeModel).toHaveBeenCalledTimes(1);
    }
  });

  it("skips large diffs", async () => {
    const result = await new ReviewService(
      "test-key",
      "gemini-test-flash",
      "gemini-fallback-test",
    ).reviewDiff("x".repeat(100_001));

    expect(result.comments).toEqual([]);
    expect(generateContent).not.toHaveBeenCalled();
  });

  it("throws after the transient retry limit so BullMQ can retry the job", async () => {
    vi.useFakeTimers();
    generateContent
      .mockRejectedValueOnce(httpError(500))
      .mockRejectedValueOnce(httpError(500))
      .mockRejectedValueOnce(httpError(500))
      .mockRejectedValueOnce(httpError(500));

    try {
      const reviewPromise = new ReviewService(
        "test-key",
        "gemini-primary-test",
        "gemini-fallback-test",
      ).reviewDiff("diff --git a/a.ts b/a.ts");
      const rejectionExpectation = expect(reviewPromise).rejects.toThrow("Gemini returned 500");
      await vi.runAllTimersAsync();

      await rejectionExpectation;
      expect(generateContent).toHaveBeenCalledTimes(4);
      expect(getGenerativeModel).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
