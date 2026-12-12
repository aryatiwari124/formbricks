"use client";

import { useTranslation } from "react-i18next";
import { type TIntegrationErrorReason, type TIntegrationLastError } from "@formbricks/types/integration";
import { Alert, AlertButton, AlertDescription } from "@/modules/ui/components/alert";

interface IntegrationErrorBannerProps {
  readonly lastError?: TIntegrationLastError;
  readonly onReconnect?: () => void;
}

const getFailureReasonMessage = (
  reason: TIntegrationErrorReason,
  t: ReturnType<typeof useTranslation>["t"]
): string => {
  switch (reason) {
    case "auth_revoked":
      return t("workspace.integrations.failure_banner.auth_revoked");
    case "insufficient_permissions":
      return t("workspace.integrations.failure_banner.insufficient_permissions");
    case "resource_not_found":
      return t("workspace.integrations.failure_banner.resource_not_found");
    case "rate_limited":
      return t("workspace.integrations.failure_banner.rate_limited");
    case "unknown":
      return t("workspace.integrations.failure_banner.unknown");
  }
};

export const IntegrationErrorBanner = ({ lastError, onReconnect }: IntegrationErrorBannerProps) => {
  const { t } = useTranslation();

  if (!lastError) {
    return null;
  }

  const showReconnectAction =
    onReconnect && (lastError.reason === "auth_revoked" || lastError.reason === "insufficient_permissions");

  return (
    <Alert variant="error" size="small" className="mb-4 w-full" role="status">
      <AlertDescription>
        <span>{getFailureReasonMessage(lastError.reason, t)}</span>
        {lastError.surveyName && (
          <span className="ml-1">
            {t("workspace.integrations.failure_banner.survey_context", { surveyName: lastError.surveyName })}
          </span>
        )}
      </AlertDescription>
      {showReconnectAction && (
        <AlertButton onClick={onReconnect}>{t("workspace.integrations.reconnect_button")}</AlertButton>
      )}
    </Alert>
  );
};
