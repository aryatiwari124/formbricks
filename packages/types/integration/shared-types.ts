import { z } from "zod";

export const ZIntegrationErrorReason = z.enum([
  "auth_revoked",
  "insufficient_permissions",
  "resource_not_found",
  "rate_limited",
  "unknown",
]);

export type TIntegrationErrorReason = z.infer<typeof ZIntegrationErrorReason>;

export const ZIntegrationLastError = z.object({
  reason: ZIntegrationErrorReason,
  occurredAt: z.string(),
  lastNotifiedAt: z.string().optional(),
  surveyId: z.string().optional(),
  surveyName: z.string().optional(),
});

export type TIntegrationLastError = z.infer<typeof ZIntegrationLastError>;

export const ZIntegrationBase = z.object({
  id: z.string(),
  workspaceId: z.cuid2(),
});

export const ZIntegrationBaseSurveyData = z.object({
  createdAt: z.date(),
  // questionIds: z.array(z.string()),
  elementIds: z.array(z.string()),
  includeVariables: z.boolean().optional(),
  includeHiddenFields: z.boolean().optional(),
  includeMetadata: z.boolean().optional(),
  includeCreatedAt: z.boolean().optional(),
  includeContactAttributes: z.boolean().optional(),
  // questions: z.string(),
  elements: z.string(),
  surveyId: z.string(),
  surveyName: z.string(),
});
