import { describe, expect, it } from "vitest";
import { loadEnv } from "../src/config/env.js";

const requiredEnvironment = {
  GITHUB_APP_ID: "123",
  GITHUB_PRIVATE_KEY_BASE64: "cHJpdmF0ZSBrZXk=",
  GITHUB_WEBHOOK_SECRET: "webhook-secret",
  GEMINI_API_KEY: "gemini-api-key",
};

describe("loadEnv", () => {
  it("defaults the Gemini model", () => {
    expect(loadEnv(requiredEnvironment).GEMINI_MODEL).toBe("gemini-3.8-flash");
    expect(loadEnv(requiredEnvironment).GEMINI_FALLBACK_MODEL).toBe("gemini-2.5-flash");
  });

  it("uses a configured Gemini model", () => {
    expect(loadEnv({
      ...requiredEnvironment,
      GEMINI_MODEL: "gemini-custom-flash",
      GEMINI_FALLBACK_MODEL: "gemini-custom-fallback",
    }).GEMINI_MODEL).toBe("gemini-custom-flash");
    expect(loadEnv({
      ...requiredEnvironment,
      GEMINI_FALLBACK_MODEL: "gemini-custom-fallback",
    }).GEMINI_FALLBACK_MODEL).toBe("gemini-custom-fallback");
  });
});
