import pino from "pino";

export const logger = pino({
  level: "info",
});

export function sanitizeLogText(value: string): string {
  return value
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
      "[REDACTED PRIVATE KEY]",
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{30,}|AKIA[0-9A-Z]{16}|sk-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "[REDACTED TOKEN]")
    .replace(
      /((?:["']?)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|webhook[_-]?secret|secret|password|private[_-]?key)(?:["']?\s*[:=]\s*))(?:"[^"]*"|'[^']*'|[^\s,;}]+)/gi,
      "$1[REDACTED]",
    );
}

export function getSafeErrorDetails(error: unknown): {
  status: number | string;
  message: string;
} {
  let status: number | string = "unknown";
  if (typeof error === "object" && error !== null && "status" in error) {
    const errorStatus = error.status;
    if (typeof errorStatus === "number" || typeof errorStatus === "string") {
      status = errorStatus;
    }
  }

  const message = error instanceof Error ? error.message : "Unknown error";
  return {
    status,
    message: sanitizeLogText(message).slice(0, 1000),
  };
}
