import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthenticationError, OperationNotAllowedError, UnknownError } from "@formbricks/types/errors";
import { TIntegrationGoogleSheets } from "@formbricks/types/integration/google-sheet";
import {
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION,
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES,
  GOOGLE_SHEET_INTEGRATION_INVALID_GRANT,
} from "@/lib/googleSheet/constants";

const mocks = vi.hoisted(() => ({
  redisSet: vi.fn(),
  redisDel: vi.fn(),
  redisAvailable: true,
  integrationFindUnique: vi.fn(),
  integrationUpdate: vi.fn(),
  membershipFindMany: vi.fn(),
  sendIntegrationFailedEmail: vi.fn(),
  loggerWarn: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    integration: {
      findUnique: mocks.integrationFindUnique,
      update: mocks.integrationUpdate,
    },
    membership: {
      findMany: mocks.membershipFindMany,
    },
  },
}));

vi.mock("@/lib/cache", () => ({
  cache: {
    getRedisClient: vi.fn(async () =>
      mocks.redisAvailable ? { set: mocks.redisSet, del: mocks.redisDel } : null
    ),
  },
}));

vi.mock("@/modules/email", () => ({
  sendIntegrationFailedEmail: mocks.sendIntegrationFailedEmail,
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    warn: mocks.loggerWarn,
    error: mocks.loggerError,
  },
}));

const { classifyIntegrationError, handleIntegrationFailureSafely, handleIntegrationSuccessSafely } =
  await import("./integration-failure");

const baseIntegration: TIntegrationGoogleSheets = {
  id: "int_1",
  type: "googleSheets",
  workspaceId: "ws_1",
  config: {
    email: "owner@example.com",
    key: {
      scope: "https://www.googleapis.com/auth/spreadsheets",
      token_type: "Bearer",
      expiry_date: 123,
      access_token: "access",
      refresh_token: "refresh",
    },
    data: [
      {
        spreadsheetId: "sheet_1",
        spreadsheetName: "Sheet 1",
        surveyId: "survey_1",
        surveyName: "NPS Survey",
        elementIds: ["q1"],
        elements: "Q1",
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      },
    ],
  },
};

describe("classifyIntegrationError", () => {
  test.each([
    [new AuthenticationError(GOOGLE_SHEET_INTEGRATION_INVALID_GRANT), "auth_revoked"],
    [new Error("invalid_auth"), "auth_revoked"],
    [new Error("Notion API error (401): unauthorized"), "auth_revoked"],
    [
      new OperationNotAllowedError(GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION),
      "insufficient_permissions",
    ],
    [new OperationNotAllowedError(GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES), "insufficient_permissions"],
    [
      new UnknownError("Error while appending data: The caller does not have permission"),
      "insufficient_permissions",
    ],
    [new Error("channel_not_found"), "resource_not_found"],
    [new Error("Requested entity was not found"), "resource_not_found"],
    [new Error("ratelimited"), "rate_limited"],
    [new Error("Something completely unexpected"), "unknown"],
  ])("maps %o to %s", (error, expected) => {
    expect(classifyIntegrationError(error)).toBe(expected);
  });
});

describe("handleIntegrationFailureSafely", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redisAvailable = true;
    mocks.redisSet.mockResolvedValue("OK");
    mocks.integrationFindUnique.mockResolvedValue({ config: structuredClone(baseIntegration.config) });
    mocks.integrationUpdate.mockResolvedValue({});
    mocks.membershipFindMany.mockResolvedValue([
      {
        organizationId: "org_1",
        user: { email: "owner@example.com", locale: "en-US" },
      },
      {
        organizationId: "org_1",
        user: { email: "manager@example.com", locale: "de-DE" },
      },
      // Duplicate email should only be sent once
      {
        organizationId: "org_1",
        user: { email: "owner@example.com", locale: "en-US" },
      },
    ]);
    mocks.sendIntegrationFailedEmail.mockResolvedValue(true);
  });

  test("persists lastError and notifies active owners and managers once when cooldown is acquired", async () => {
    await handleIntegrationFailureSafely({
      integration: baseIntegration,
      surveyId: "survey_1",
      surveyName: "NPS Survey",
      error: new Error("The caller does not have permission"),
    });

    expect(mocks.redisSet).toHaveBeenCalledWith(
      "fb:integration:failure_notify:int_1:survey_1:insufficient_permissions",
      "1",
      { NX: true, EX: 86400 }
    );
    expect(mocks.integrationUpdate).toHaveBeenCalledWith({
      where: { id: "int_1" },
      data: {
        config: expect.objectContaining({
          lastError: expect.objectContaining({
            reason: "insufficient_permissions",
            surveyId: "survey_1",
            surveyName: "NPS Survey",
            lastNotifiedAt: expect.any(String),
          }),
        }),
      },
    });
    expect(mocks.sendIntegrationFailedEmail).toHaveBeenCalledTimes(2);
    expect(mocks.sendIntegrationFailedEmail).toHaveBeenCalledWith({
      email: "owner@example.com",
      locale: "en-US",
      organizationId: "org_1",
      workspaceId: "ws_1",
      surveyId: "survey_1",
      surveyName: "NPS Survey",
      integrationName: "Google Sheets",
      integrationSlug: "google-sheets",
      reason: "insufficient_permissions",
    });
  });

  test("skips email notification when Redis cooldown is already active", async () => {
    mocks.redisSet.mockResolvedValue(null);

    await handleIntegrationFailureSafely({
      integration: {
        ...baseIntegration,
        config: {
          ...baseIntegration.config,
          lastError: {
            reason: "insufficient_permissions",
            occurredAt: new Date().toISOString(),
            lastNotifiedAt: new Date().toISOString(),
            surveyId: "survey_1",
          },
        },
      },
      surveyId: "survey_1",
      surveyName: "NPS Survey",
      error: new Error("The caller does not have permission"),
    });

    expect(mocks.sendIntegrationFailedEmail).not.toHaveBeenCalled();
    expect(mocks.integrationUpdate).not.toHaveBeenCalled();
  });

  test("falls back to DB lastNotifiedAt cooldown when Redis is unavailable", async () => {
    mocks.redisAvailable = false;

    await handleIntegrationFailureSafely({
      integration: {
        ...baseIntegration,
        config: {
          ...baseIntegration.config,
          lastError: {
            reason: "insufficient_permissions",
            occurredAt: new Date().toISOString(),
            lastNotifiedAt: new Date().toISOString(),
            surveyId: "survey_1",
          },
        },
      },
      surveyId: "survey_1",
      surveyName: "NPS Survey",
      error: new Error("The caller does not have permission"),
    });

    expect(mocks.sendIntegrationFailedEmail).not.toHaveBeenCalled();
  });

  test("never throws if email sending or DB update fails", async () => {
    mocks.sendIntegrationFailedEmail.mockRejectedValue(new Error("SMTP down"));

    await expect(
      handleIntegrationFailureSafely({
        integration: baseIntegration,
        surveyId: "survey_1",
        surveyName: "NPS Survey",
        error: new Error("invalid_grant"),
      })
    ).resolves.toBeUndefined();

    expect(mocks.loggerError).toHaveBeenCalled();
  });
});

describe("handleIntegrationSuccessSafely", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.redisAvailable = true;
    mocks.integrationUpdate.mockResolvedValue({});
  });

  test("no-ops when integration has no lastError", async () => {
    await handleIntegrationSuccessSafely(baseIntegration, "survey_1");

    expect(mocks.integrationFindUnique).not.toHaveBeenCalled();
  });

  test("does not clear a different survey's permission error", async () => {
    const failingOtherSurvey: TIntegrationGoogleSheets = {
      ...baseIntegration,
      config: {
        ...baseIntegration.config,
        lastError: {
          reason: "insufficient_permissions",
          occurredAt: "2026-01-01T00:00:00.000Z",
          surveyId: "survey_2",
        },
      },
    };

    await handleIntegrationSuccessSafely(failingOtherSurvey, "survey_1");

    expect(mocks.integrationUpdate).not.toHaveBeenCalled();
  });

  test("clears lastError and deletes cooldown key when the failing survey succeeds", async () => {
    const failingIntegration: TIntegrationGoogleSheets = {
      ...baseIntegration,
      config: {
        ...baseIntegration.config,
        lastError: {
          reason: "insufficient_permissions",
          occurredAt: "2026-01-01T00:00:00.000Z",
          surveyId: "survey_1",
        },
      },
    };
    mocks.integrationFindUnique.mockResolvedValue({ config: structuredClone(failingIntegration.config) });

    await handleIntegrationSuccessSafely(failingIntegration, "survey_1");

    expect(mocks.integrationUpdate).toHaveBeenCalledWith({
      where: { id: "int_1" },
      data: {
        config: expect.not.objectContaining({ lastError: expect.anything() }),
      },
    });
    expect(mocks.redisDel).toHaveBeenCalledWith(
      "fb:integration:failure_notify:int_1:survey_1:insufficient_permissions"
    );
  });
});
