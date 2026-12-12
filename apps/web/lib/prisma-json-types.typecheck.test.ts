import "server-only";
import { expectTypeOf, test } from "vitest";
import type { prisma } from "@formbricks/database";
import type { Prisma, Survey } from "@formbricks/database/prisma";
import type { TChartConfig, TChartQuery } from "@formbricks/types/analysis";
import type { TIntegrationConfig } from "@formbricks/types/integration";
import type { TResponseData, TResponseVariables } from "@formbricks/types/responses";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import type { TSurveyWelcomeCard } from "@formbricks/types/surveys/types";

type TIsAny<T> = 0 extends 1 & T ? true : false;

test("downstream consumers receive concrete PrismaJson types instead of any", () => {
  type TSurveyQueryRow = NonNullable<Awaited<ReturnType<typeof prisma.survey.findUnique>>>;
  type TSurveyPayload = Prisma.SurveyGetPayload<object>;
  type TIntegrationRow = NonNullable<Awaited<ReturnType<typeof prisma.integration.findUnique>>>;
  type TResponseRow = NonNullable<Awaited<ReturnType<typeof prisma.response.findUnique>>>;
  type TChartRow = NonNullable<Awaited<ReturnType<typeof prisma.chart.findUnique>>>;

  expectTypeOf<TIsAny<TSurveyQueryRow["welcomeCard"]>>().toEqualTypeOf<false>();
  expectTypeOf<TIsAny<TSurveyPayload["welcomeCard"]>>().toEqualTypeOf<false>();
  expectTypeOf<TIsAny<Survey["welcomeCard"]>>().toEqualTypeOf<false>();
  expectTypeOf<TIsAny<TIntegrationRow["config"]>>().toEqualTypeOf<false>();
  expectTypeOf<TIsAny<TResponseRow["data"]>>().toEqualTypeOf<false>();

  expectTypeOf<TSurveyQueryRow["welcomeCard"]>().toEqualTypeOf<TSurveyWelcomeCard>();
  expectTypeOf<TSurveyQueryRow["blocks"]>().toEqualTypeOf<TSurveyBlock[]>();
  expectTypeOf<TIntegrationRow["config"]>().toEqualTypeOf<TIntegrationConfig>();
  expectTypeOf<TResponseRow["data"]>().toEqualTypeOf<TResponseData>();
  expectTypeOf<TResponseRow["variables"]>().toEqualTypeOf<TResponseVariables>();
  expectTypeOf<TChartRow["query"]>().toEqualTypeOf<TChartQuery>();
  expectTypeOf<TChartRow["config"]>().toEqualTypeOf<TChartConfig>();
});
