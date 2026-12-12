import { Container, Heading, Text } from "react-email";
import { EmailButton } from "../../src/components/email-button";
import { EmailFooter } from "../../src/components/email-footer";
import { EmailTemplate } from "../../src/components/email-template";
import { exampleData } from "../../src/lib/example-data";
import { t as mockT } from "../../src/lib/mock-translate";
import { TEmailTemplateLegalProps } from "../../src/types/email";
import { TFunction } from "../../src/types/translations";

export type TIntegrationFailureEmailReason =
  | "auth_revoked"
  | "insufficient_permissions"
  | "resource_not_found"
  | "rate_limited"
  | "unknown";

interface IntegrationFailedEmailProps extends TEmailTemplateLegalProps {
  readonly integrationName: string;
  readonly surveyName: string;
  readonly reason: TIntegrationFailureEmailReason;
  readonly settingsLink: string;
  readonly t?: TFunction;
}

/**
 * Notifies workspace maintainers when a third-party integration fails to deliver a survey response.
 */
export function IntegrationFailedEmail({
  integrationName,
  surveyName,
  reason,
  settingsLink,
  t = mockT,
  ...legalProps
}: Readonly<IntegrationFailedEmailProps>): React.JSX.Element {
  const advice: Record<TIntegrationFailureEmailReason, string> = {
    auth_revoked: t("emails.integration_failed_email_reason_auth_revoked", { integrationName }),
    insufficient_permissions: t("emails.integration_failed_email_reason_insufficient_permissions", {
      integrationName,
    }),
    resource_not_found: t("emails.integration_failed_email_reason_resource_not_found", { integrationName }),
    rate_limited: t("emails.integration_failed_email_reason_rate_limited", { integrationName }),
    unknown: t("emails.integration_failed_email_reason_unknown", { integrationName }),
  };

  return (
    <EmailTemplate t={t} {...legalProps}>
      <Container>
        <Heading>{t("emails.integration_failed_email_heading", { integrationName })}</Heading>
        <Text className="text-sm">
          {t("emails.integration_failed_email_text", { integrationName, surveyName })}
        </Text>
        <Text className="text-sm">{advice[reason]}</Text>
        <EmailButton href={settingsLink} label={t("emails.integration_failed_email_open_settings")} />
        <EmailFooter t={t} />
      </Container>
    </EmailTemplate>
  );
}

export default function IntegrationFailedEmailPreview(): React.JSX.Element {
  return <IntegrationFailedEmail {...exampleData.integrationFailedEmail} />;
}
