import "server-only";
import { createCacheKey } from "@formbricks/cache";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { AuthenticationError, OperationNotAllowedError } from "@formbricks/types/errors";
import {
  type TIntegration,
  type TIntegrationErrorReason,
  type TIntegrationLastError,
  type TIntegrationType,
} from "@formbricks/types/integration";
import { ZUserLocale } from "@formbricks/types/user";
import { cache } from "@/lib/cache";
import {
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION,
  GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES,
} from "@/lib/googleSheet/constants";
import { loggableError } from "@/lib/utils/loggable-error";
import { sendIntegrationFailedEmail } from "@/modules/email";

export const FAILURE_NOTIFICATION_COOLDOWN_SECONDS = 24 * 60 * 60;
const LAST_ERROR_OCCURRED_REFRESH_MS = 60 * 60 * 1000;

const INTEGRATION_META: Partial<Record<TIntegrationType, { name: string; slug: string }>> = {
  googleSheets: { name: "Google Sheets", slug: "google-sheets" },
  slack: { name: "Slack", slug: "slack" },
  airtable: { name: "Airtable", slug: "airtable" },
  notion: { name: "Notion", slug: "notion" },
};

const getFailureNotifyCacheKey = (integrationId: string, surveyId: string, reason: TIntegrationErrorReason) =>
  createCacheKey.custom("integration", "failure_notify", `${integrationId}:${surveyId}:${reason}`);

const ERROR_PATTERNS: ReadonlyArray<readonly [TIntegrationErrorReason, readonly string[]]> = [
  [
    "rate_limited",
    ["rate_limit", "ratelimited", "rate limited", "too many requests", "quota exceeded", "(429)"],
  ],
  [
    "auth_revoked",
    [
      "invalid_grant",
      "invalid_auth",
      "token_revoked",
      "token_expired",
      "account_inactive",
      "not_authed",
      "unauthorized",
      "invalid_token",
      "failed to get airtable token",
      "no refresh token",
      "(401)",
    ],
  ],
  [
    "insufficient_permissions",
    [
      "insufficient_permission",
      "insufficient_scopes",
      "insufficient authentication scopes",
      "missing_scope",
      "caller does not have",
      "restricted_resource",
      "not_in_channel",
      "invalid_permissions",
      "access denied",
      "permission",
      "forbidden",
      "(403)",
    ],
  ],
  [
    "resource_not_found",
    ["channel_not_found", "object_not_found", "entity was not found", "not found", "not_found", "(404)"],
  ],
];

/**
 * Classifies an integration provider error into a safe, actionable category without leaking raw
 * OAuth payloads, respondent data, or internal stack traces.
 */
export const classifyIntegrationError = (error: unknown): TIntegrationErrorReason => {
  if (error instanceof AuthenticationError) {
    return "auth_revoked";
  }

  if (
    error instanceof OperationNotAllowedError &&
    (error.message === GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_PERMISSION ||
      error.message === GOOGLE_SHEET_INTEGRATION_INSUFFICIENT_SCOPES)
  ) {
    return "insufficient_permissions";
  }

  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  const match = ERROR_PATTERNS.find(([, patterns]) => patterns.some((pattern) => msg.includes(pattern)));
  return match ? match[0] : "unknown";
};

const isWithinCooldownFallback = (
  lastError: TIntegrationLastError | undefined,
  surveyId: string,
  reason: TIntegrationErrorReason,
  nowMs: number
): boolean => {
  if (!lastError?.lastNotifiedAt) {
    return false;
  }

  if (lastError.reason !== reason || lastError.surveyId !== surveyId) {
    return false;
  }

  const lastNotifiedMs = Date.parse(lastError.lastNotifiedAt);
  if (Number.isNaN(lastNotifiedMs)) {
    return false;
  }

  return nowMs - lastNotifiedMs < FAILURE_NOTIFICATION_COOLDOWN_SECONDS * 1000;
};

const acquireFailureNotificationSlot = async (
  integration: TIntegration,
  surveyId: string,
  reason: TIntegrationErrorReason,
  nowMs: number
): Promise<boolean> => {
  try {
    const redis = await cache.getRedisClient();
    if (redis) {
      const key = getFailureNotifyCacheKey(integration.id, surveyId, reason);
      const acquired = await redis.set(key, "1", {
        NX: true,
        EX: FAILURE_NOTIFICATION_COOLDOWN_SECONDS,
      });
      return acquired === "OK";
    }
  } catch (err) {
    logger.warn(
      { integrationId: integration.id, err: loggableError(err) },
      "Redis unavailable for integration failure notification deduplication; falling back to DB timestamp"
    );
  }

  return !isWithinCooldownFallback(integration.config.lastError, surveyId, reason, nowMs);
};

const persistIntegrationLastError = async (
  integrationId: string,
  nextError: TIntegrationLastError
): Promise<void> => {
  const existing = await prisma.integration.findUnique({
    where: { id: integrationId },
    select: { config: true },
  });

  if (
    !existing ||
    !existing.config ||
    typeof existing.config !== "object" ||
    Array.isArray(existing.config)
  ) {
    return;
  }

  const nextConfig = {
    ...(existing.config as Record<string, unknown>),
    lastError: nextError,
  } as Prisma.InputJsonValue;

  await prisma.integration.update({
    where: { id: integrationId },
    data: { config: nextConfig },
  });
};

const shouldWriteLastError = (
  current: TIntegrationLastError | undefined,
  nextReason: TIntegrationErrorReason,
  surveyId: string,
  shouldNotify: boolean,
  nowMs: number
): boolean => {
  if (!current || shouldNotify) {
    return true;
  }

  if (current.reason !== nextReason || current.surveyId !== surveyId) {
    return true;
  }

  const occurredMs = Date.parse(current.occurredAt);
  return Number.isNaN(occurredMs) || nowMs - occurredMs >= LAST_ERROR_OCCURRED_REFRESH_MS;
};

const loadFailureRecipients = async (workspaceId: string) => {
  const memberships = await prisma.membership.findMany({
    where: {
      organization: {
        workspaces: {
          some: { id: workspaceId },
        },
      },
      role: { in: ["owner", "manager"] },
      accepted: true,
      user: { isActive: true },
    },
    select: {
      organizationId: true,
      user: {
        select: {
          email: true,
          locale: true,
        },
      },
    },
  });

  const seenEmails = new Set<string>();
  const recipients: Array<{
    email: string;
    locale: ReturnType<typeof ZUserLocale.parse>;
    organizationId: string;
  }> = [];

  for (const membership of memberships) {
    const email = membership.user.email;
    if (seenEmails.has(email)) continue;
    seenEmails.add(email);
    recipients.push({
      email,
      locale: ZUserLocale.catch("en-US").parse(membership.user.locale),
      organizationId: membership.organizationId,
    });
  }

  return recipients;
};

/**
 * Records an integration failure and emails workspace owners/managers at most once per cooldown
 * window. Never throws so response pipeline side effects keep running.
 */
export const handleIntegrationFailureSafely = async ({
  integration,
  surveyId,
  surveyName,
  error,
}: {
  integration: TIntegration;
  surveyId: string;
  surveyName: string;
  error: unknown;
}): Promise<void> => {
  try {
    const meta = INTEGRATION_META[integration.type];
    if (!meta) return;

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const reason = classifyIntegrationError(error);
    const shouldNotify = await acquireFailureNotificationSlot(integration, surveyId, reason, nowMs);

    const existingLastError = integration.config.lastError;
    const nextLastError: TIntegrationLastError = {
      reason,
      occurredAt: nowIso,
      surveyId,
      surveyName,
      lastNotifiedAt: shouldNotify ? nowIso : existingLastError?.lastNotifiedAt,
    };

    if (shouldWriteLastError(existingLastError, reason, surveyId, shouldNotify, nowMs)) {
      await persistIntegrationLastError(integration.id, nextLastError);
    }

    if (!shouldNotify) {
      return;
    }

    const recipients = await loadFailureRecipients(integration.workspaceId);
    if (recipients.length === 0) {
      return;
    }

    const results = await Promise.allSettled(
      recipients.map((recipient) =>
        sendIntegrationFailedEmail({
          email: recipient.email,
          locale: recipient.locale,
          organizationId: recipient.organizationId,
          workspaceId: integration.workspaceId,
          surveyId,
          surveyName,
          integrationName: meta.name,
          integrationSlug: meta.slug,
          reason,
        })
      )
    );

    for (const result of results) {
      if (result.status === "rejected") {
        logger.error(
          { integrationId: integration.id, surveyId, reason, err: loggableError(result.reason) },
          "Failed to send integration failure notification email"
        );
      }
    }
  } catch (err) {
    logger.error(
      { integrationId: integration.id, surveyId, err: loggableError(err) },
      "Error handling integration failure notification"
    );
  }
};

/**
 * Clears `config.lastError` once the failing survey mapping (or an auth-revoked integration)
 * succeeds again, and removes the cooldown key so future regressions notify immediately.
 */
export const handleIntegrationSuccessSafely = async (
  integration: TIntegration,
  surveyId: string
): Promise<void> => {
  const lastError = integration.config.lastError;
  if (!lastError) {
    return;
  }

  const isResolved =
    !lastError.surveyId || lastError.surveyId === surveyId || lastError.reason === "auth_revoked";
  if (!isResolved) {
    return;
  }

  try {
    const existing = await prisma.integration.findUnique({
      where: { id: integration.id },
      select: { config: true },
    });

    if (existing?.config && typeof existing.config === "object" && !Array.isArray(existing.config)) {
      const { lastError: _removed, ...restConfig } = existing.config as Record<string, unknown>;
      await prisma.integration.update({
        where: { id: integration.id },
        data: { config: restConfig as Prisma.InputJsonValue },
      });
    }

    try {
      const redis = await cache.getRedisClient();
      if (redis && lastError.surveyId) {
        await redis.del(getFailureNotifyCacheKey(integration.id, lastError.surveyId, lastError.reason));
      }
    } catch (err) {
      logger.warn(
        { integrationId: integration.id, err: loggableError(err) },
        "Failed to clear integration failure cooldown key from Redis"
      );
    }
  } catch (err) {
    logger.error(
      { integrationId: integration.id, surveyId, err: loggableError(err) },
      "Error clearing integration failure status"
    );
  }
};
