import { describe, expectTypeOf, test } from "vitest";
import type { TActionClassNoCodeConfig } from "@formbricks/types/action-classes";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { TIntegrationConfig } from "@formbricks/types/integration";
import type { TOrganizationWhitelabel } from "@formbricks/types/organizations";
import type {
  TResponseData,
  TResponseMeta,
  TResponseTtc,
  TResponseVariables,
} from "@formbricks/types/responses";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { TSurveyEnding, TSurveyWelcomeCard } from "@formbricks/types/surveys/types";
import type { prisma } from "./client";
import type { ActionClass, Chart, Integration, Organization, Response, Survey } from "./prisma";

type TIsAny<T> = 0 extends 1 & T ? true : false;

describe("PrismaJson types", () => {
  test("never infer Prisma JSON model fields as any", () => {
    type TSurveyRow = NonNullable<Awaited<ReturnType<typeof prisma.survey.findUnique>>>;
    type TIntegrationRow = NonNullable<Awaited<ReturnType<typeof prisma.integration.findUnique>>>;
    type TResponseRow = NonNullable<Awaited<ReturnType<typeof prisma.response.findUnique>>>;

    expectTypeOf<TIsAny<Survey["welcomeCard"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<Survey["blocks"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<TSurveyRow["welcomeCard"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<TSurveyRow["blocks"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<Integration["config"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<TIntegrationRow["config"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<Response["data"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<TResponseRow["data"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<Organization["whitelabel"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<ActionClass["noCodeConfig"]>>().toEqualTypeOf<false>();
    expectTypeOf<TIsAny<Chart["query"]>>().toEqualTypeOf<false>();
  });

  test("map Prisma JSON fields to their concrete domain types", () => {
    expectTypeOf<Survey["welcomeCard"]>().toEqualTypeOf<TSurveyWelcomeCard>();
    expectTypeOf<Survey["blocks"]>().toEqualTypeOf<TSurveyBlock[]>();
    expectTypeOf<Survey["endings"]>().toEqualTypeOf<TSurveyEnding[]>();
    expectTypeOf<Integration["config"]>().toEqualTypeOf<TIntegrationConfig>();
    expectTypeOf<Response["data"]>().toEqualTypeOf<TResponseData>();
    expectTypeOf<Response["variables"]>().toEqualTypeOf<TResponseVariables>();
    expectTypeOf<Response["ttc"]>().toEqualTypeOf<TResponseTtc>();
    expectTypeOf<Response["meta"]>().toEqualTypeOf<TResponseMeta>();
    expectTypeOf<Organization["whitelabel"]>().toEqualTypeOf<TOrganizationWhitelabel>();
    expectTypeOf<ActionClass["noCodeConfig"]>().toEqualTypeOf<TActionClassNoCodeConfig | null>();
    expectTypeOf<Chart["query"]>().toEqualTypeOf<TChartQuery>();
    expectTypeOf<Chart["config"]>().toEqualTypeOf<TChartConfig>();
  });
});
