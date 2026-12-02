import { Octokit } from "@octokit/rest";
import { createAppAuth } from "@octokit/auth-app";
import { z } from "zod";
import { getSafeErrorDetails, logger } from "../utils/logger.js";

export const pullRequestDiffSchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  pullRequestNumber: z.number().int().positive(),
  installationId: z.number().int().positive(),
});

export type PullRequestDiffRequest = z.infer<typeof pullRequestDiffSchema>;

const pullRequestReviewSchema = pullRequestDiffSchema.extend({
  headSha: z.string().regex(/^[a-f0-9]{40,64}$/i),
});

export type PullRequestReviewRequest = z.infer<typeof pullRequestReviewSchema>;

export type ReviewComment = {
  path: string;
  line: number;
  body: string;
};

export class GitHubService {
  private readonly privateKey: string;

  constructor(
    private readonly appId: string,
    privateKeyBase64: string,
  ) {
    this.privateKey = Buffer.from(privateKeyBase64, "base64").toString("utf8");
  }

  async fetchPullRequestDiff(request: PullRequestDiffRequest): Promise<string> {
    const parsed = pullRequestDiffSchema.parse(request);
    const octokit = await this.createInstallationClient(parsed.installationId);
    const response = await octokit.pulls.get({
      owner: parsed.owner,
      repo: parsed.repo,
      pull_number: parsed.pullRequestNumber,
      mediaType: { format: "diff" },
    });

    if (typeof response.data !== "string") {
      throw new Error("GitHub returned an unexpected pull request diff type");
    }
    return response.data;
  }

  async postReview(
    request: PullRequestReviewRequest,
    comments: ReviewComment[],
    summary: string,
  ): Promise<void> {
    const parsed = pullRequestReviewSchema.parse(request);
    const octokit = await this.createInstallationClient(parsed.installationId);
    const failedComments: ReviewComment[] = [];

    for (const comment of comments) {
      try {
        const response = await octokit.pulls.createReviewComment({
          owner: parsed.owner,
          repo: parsed.repo,
          pull_number: parsed.pullRequestNumber,
          commit_id: parsed.headSha,
          path: comment.path,
          line: comment.line,
          side: "RIGHT",
          body: comment.body,
        });
        logger.info(
          {
            repository: parsed.repo,
            pullRequestNumber: parsed.pullRequestNumber,
            path: comment.path,
            line: comment.line,
            status: response.status,
          },
          "GitHub inline comment posted",
        );
      } catch (error: unknown) {
        const details = getSafeErrorDetails(error);
        logger.error(
          {
            repository: parsed.repo,
            pullRequestNumber: parsed.pullRequestNumber,
            path: comment.path,
            line: comment.line,
            status: details.status,
            message: details.message,
          },
          "GitHub inline comment failed; adding finding to summary",
        );
        failedComments.push(comment);
      }
    }

    const fallbackSection = failedComments.length > 0
      ? `\n\n## Findings that could not be posted inline\n${failedComments
        .map((comment) => `- **${comment.path}:${comment.line}**\n  ${comment.body}`)
        .join("\n")}`
      : "";

    try {
      const response = await octokit.issues.createComment({
        owner: parsed.owner,
        repo: parsed.repo,
        issue_number: parsed.pullRequestNumber,
        body: `${summary}${fallbackSection}`,
      });
      logger.info(
        {
          repository: parsed.repo,
          pullRequestNumber: parsed.pullRequestNumber,
          fallbackFindingCount: failedComments.length,
          status: response.status,
        },
        "GitHub PR summary comment posted",
      );
    } catch (error: unknown) {
      const details = getSafeErrorDetails(error);
      logger.error(
        {
          repository: parsed.repo,
          pullRequestNumber: parsed.pullRequestNumber,
          status: details.status,
          message: details.message,
        },
        "GitHub PR summary comment failed",
      );
      throw new Error(
        `GitHub PR summary comment failed with status ${details.status}: ${details.message}`,
      );
    }
  }

  private async createInstallationClient(installationId: number): Promise<Octokit> {
    return new Octokit({
      authStrategy: createAppAuth,
      auth: {
        appId: this.appId,
        privateKey: this.privateKey,
        installationId,
      },
    });
  }
}
