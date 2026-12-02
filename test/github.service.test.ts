import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const createReviewComment = vi.fn();
const createComment = vi.fn();
const octokitOptions: unknown[] = [];
const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@octokit/rest", () => ({
  Octokit: class {
    constructor(options: unknown) {
      octokitOptions.push(options);
    }

    pulls = { get, createReviewComment };
    issues = { createComment };
  },
}));

vi.mock("@octokit/auth-app", () => ({
  createAppAuth: vi.fn(),
}));

vi.mock("../src/utils/logger.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/utils/logger.js")>();
  return { ...actual, logger: loggerMocks };
});

import { GitHubService } from "../src/services/github.service.js";

describe("GitHubService", () => {
  beforeEach(() => {
    get.mockReset();
    createReviewComment.mockReset();
    createComment.mockReset();
    loggerMocks.info.mockReset();
    loggerMocks.error.mockReset();
  });

  it("decodes the base64 private key for GitHub App authentication", async () => {
    get.mockResolvedValue({ data: "diff" });
    const privateKey = "test private key";
    const encodedKey = Buffer.from(privateKey, "utf8").toString("base64");
    const service = new GitHubService("123", encodedKey);

    await service.fetchPullRequestDiff({
      owner: "octo",
      repo: "demo",
      pullRequestNumber: 7,
      installationId: 99,
    });

    expect(octokitOptions.at(-1)).toEqual({
      authStrategy: expect.any(Function),
      auth: {
        appId: "123",
        privateKey,
        installationId: 99,
      },
    });
  });

  it("fetches the pull request diff", async () => {
    get.mockResolvedValue({ data: "diff --git a/a.ts b/a.ts" });
    const service = new GitHubService("123", Buffer.from("private-key").toString("base64"));

    const result = await service.fetchPullRequestDiff({
      owner: "octo",
      repo: "demo",
      pullRequestNumber: 7,
      installationId: 99,
    });

    expect(result).toBe("diff --git a/a.ts b/a.ts");
    expect(get).toHaveBeenCalledWith(expect.objectContaining({
      owner: "octo",
      repo: "demo",
      pull_number: 7,
    }));
  });

  it("posts summary and inline comments", async () => {
    createReviewComment.mockResolvedValue({ status: 201, data: {} });
    createComment.mockResolvedValue({ status: 201, data: {} });
    const service = new GitHubService("123", Buffer.from("private-key").toString("base64"));

    await service.postReview(
      {
        owner: "octo",
        repo: "demo",
        pullRequestNumber: 7,
        installationId: 99,
        headSha: "a".repeat(40),
      },
      [{ path: "a.ts", line: 3, body: "Fix this" }],
      "Review summary",
    );

    expect(createReviewComment).toHaveBeenCalledWith(expect.objectContaining({
      path: "a.ts",
      line: 3,
      side: "RIGHT",
      commit_id: "a".repeat(40),
      body: "Fix this",
    }));
    expect(createComment).toHaveBeenCalledWith(expect.objectContaining({
      issue_number: 7,
      body: "Review summary",
    }));
    expect(loggerMocks.info).toHaveBeenCalledWith(
      expect.objectContaining({ status: 201, path: "a.ts", line: 3 }),
      "GitHub inline comment posted",
    );
    expect(loggerMocks.info).toHaveBeenCalledWith(
      expect.objectContaining({ status: 201, fallbackFindingCount: 0 }),
      "GitHub PR summary comment posted",
    );
  });

  it("falls back to the PR summary when an inline comment fails", async () => {
    const inlineError = Object.assign(new Error("line is not part of the diff"), { status: 422 });
    createReviewComment.mockRejectedValue(inlineError);
    createComment.mockResolvedValue({ status: 201, data: {} });
    const service = new GitHubService("123", Buffer.from("private-key").toString("base64"));
    const finding = { path: "a.ts", line: 3, body: "Fix this" };

    await service.postReview(
      {
        owner: "octo",
        repo: "demo",
        pullRequestNumber: 7,
        installationId: 99,
        headSha: "a".repeat(40),
      },
      [finding],
      "Review summary",
    );

    expect(createComment).toHaveBeenCalledWith(expect.objectContaining({
      body: expect.stringContaining("**a.ts:3**\n  Fix this"),
    }));
    expect(loggerMocks.error).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 422,
        message: "line is not part of the diff",
        path: "a.ts",
      }),
      "GitHub inline comment failed; adding finding to summary",
    );
  });
});
