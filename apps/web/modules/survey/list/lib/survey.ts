import "server-only";
import { createId } from "@paralleldrive/cuid2";
import { cache as reactCache } from "react";
import { z } from "zod";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import {
  linkedToDesiredEmbeddedFields,
  toLegacyEmbeddedFields,
} from "@formbricks/types/embedded-data-mapping";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import {
  DatabaseError,
  InvalidInputError,
  OperationNotAllowedError,
  ResourceNotFoundError,
} from "@formbricks/types/errors";
import { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyFilterCriteria } from "@formbricks/types/surveys/types";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { getOrganizationByWorkspaceId } from "@/lib/organization/service";
import { fillSurveyBlockCodes } from "@/lib/survey/fill-codes";
import { checkForInvalidMediaInBlocks } from "@/lib/survey/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { resolveSurveyActorContext } from "@/lib/survey/visibility/actor-context";
import { resolveSurveyCreationFacts } from "@/lib/survey/visibility/creation";
import { WorkspaceSurveyLimitError, assertWorkspaceSurveyLimit } from "@/lib/survey/visibility/limit";
import { type TSurveyVisibilityFilter, buildSurveyAccessWhere } from "@/lib/survey/visibility/predicate";
import { validateInputs } from "@/lib/utils/validate";
import { getTranslate } from "@/lingodotdev/server";
import { resolveCopiedSurveyCustomCss } from "@/modules/custom-css/lib/service";
import { assertSegmentSurveyFiltersVisible } from "@/modules/ee/contacts/segments/lib/helper";
import { getIsQuotasEnabled } from "@/modules/ee/license-check/lib/utils";
import { getQuotas } from "@/modules/ee/quotas/lib/quotas";
import { assertCanWriteCustomHeadScripts } from "@/modules/survey/lib/custom-head-scripts-permission";
import { buildWhereClause } from "@/modules/survey/lib/utils";
import { doesWorkspaceExist, getWorkspaceWithLanguages } from "@/modules/survey/list/lib/workspace";
import type { TWorkspaceWithLanguages } from "@/modules/survey/list/types/surveys";

const getExistingSurvey = async (surveyId: string) => {
  return await prisma.survey.findUnique({
    where: {
      id: surveyId,
    },
    select: {
      name: true,
      type: true,
      languages: {
        select: {
          default: true,
          enabled: true,
          language: {
            select: {
              code: true,
              alias: true,
            },
          },
        },
      },
      welcomeCard: true,
      questions: true,
      blocks: true,
      endings: true,
      // ENG-3228: the copy follows the source's ROWS — the legacy shape cannot say that a field is a
      // link to the workspace library, so copying it localized every shared field a survey had.
      // Since ENG-2404 the rows are all there is. Selected with the row's ownership (`key`) and id
      // so `planCopiedEmbeddedFields` can decide per field whether to re-link it or clone it.
      embeddedDataLinks: {
        select: {
          storageKey: true,
          embeddedData: {
            select: {
              id: true,
              key: true,
              name: true,
              source: true,
              dataType: true,
              defaultValue: true,
              locked: true,
            },
          },
        },
        orderBy: [{ order: "asc" }, { storageKey: "asc" }],
      },
      surveyClosedMessage: true,
      singleUse: true,
      workspaceOverwrites: true,
      styling: true,
      segment: true,
      followUps: true,
      displayOption: true,
      recontactDays: true,
      displayLimit: true,
      // Behaviour, presentation and security settings. The copy is built by spreading whatever this
      // select returns, so a settings column missing here is not reset on purpose — it is never read,
      // and the new row silently falls back to its database default. That is how duplicates lost PIN
      // protection, response limits and redirect URLs (ENG-2144), and the recontact fields before
      // that (#6802). Add new Survey settings columns here; `survey.test.ts` fails if you forget.
      redirectUrl: true,
      autoComplete: true,
      autoClose: true,
      keepEndingCardOpen: true,
      delay: true,
      displayPercentage: true,
      showConditions: true,
      startLogic: true,
      showLanguageSwitch: true,
      autoSelectLanguage: true,
      pin: true,
      recaptcha: true,
      isVerifyEmailEnabled: true,
      isAnonymizeResponsesEnabled: true,
      isCaptureIpEnabled: true,
      isBackButtonHidden: true,
      isAutoProgressingEnabled: true,
      metadata: true,
      customHeadScripts: true,
      customHeadScriptsMode: true,
      // ENG-2949: read for its source only. It is never spread into the copy; the copy gets this source
      // processed afresh under the destination's plan (`resolveCopiedSurveyCustomCss`).
      customCss: true,
      inlineTriggers: true,
      // `publishOn` and `closeOn` are the deliberate exceptions. The scheduler promotes a survey on
      // `paused` + publishOn <= now and closes it on `inProgress` + closeOn <= now, so a copy that
      // inherited a date already in the past would complete itself on the first tick after the user
      // publishes it. They are also normalised against each other on save, which this path bypasses.
      triggers: {
        select: {
          actionClass: {
            select: {
              id: true,
              name: true,
              description: true,
              type: true,
              key: true,
              noCodeConfig: true,
            },
          },
        },
      },
    },
  });
};

/** The source survey's Embedded Data links, exactly as {@link getExistingSurvey} selects them. */
type TSourceEmbeddedLinks = NonNullable<Awaited<ReturnType<typeof getExistingSurvey>>>["embeddedDataLinks"];

/**
 * What the copy's Embedded Data should be, one entry per field the source survey has (ENG-3228).
 *
 * The three cases, and why they differ:
 *
 * - **A local field** is the survey's own, so the copy gets its own — same definition, no library
 *   link. This is what every copy did to every field before the rows existed.
 * - **A shared field, same workspace.** The library row is right there, so the copy links the same
 *   row under the same storage key and the two surveys go on sharing one definition.
 * - **A shared field, another workspace.** Definitions do not cross a workspace boundary, so the
 *   copy looks for the same field in the target's library — same `key`, `source` and `dataType`,
 *   because a `plan` that is ingested text over here and computed over there is a different field
 *   wearing the same name — and links it when it finds one. This mirrors what the segment handling
 *   a few lines below already does for a public segment of the same title.
 *
 * When there is no match the field is **localized**: the copy gets a private definition rather than
 * losing the field. It takes the library `key` as its name, not the display label, because a local
 * field's name is the legacy variable name or hidden field id the copy's derived `variables` /
 * `hiddenFields` will carry, and a label like `Plan tier` is not a legal one. The storage key is
 * preserved either way — it is the address recall tokens and logic operands inside the copied blocks
 * already point at.
 */
const planCopiedEmbeddedFields = async (
  links: TSourceEmbeddedLinks,
  { isSameWorkspace, targetWorkspaceId }: { isSameWorkspace: boolean; targetWorkspaceId: string }
): Promise<TLinkedEmbeddedField[]> => {
  const sharedKeys = links.map((link) => link.embeddedData.key).filter((key) => key !== null);

  const targetLibrary =
    !isSameWorkspace && sharedKeys.length > 0
      ? await prisma.embeddedData.findMany({
          where: { workspaceId: targetWorkspaceId, surveyId: null, key: { in: sharedKeys } },
          select: {
            id: true,
            key: true,
            name: true,
            source: true,
            dataType: true,
            defaultValue: true,
            locked: true,
          },
        })
      : [];
  const librarySignature = (row: { key: string | null; source: string; dataType: string }): string =>
    `${row.key}|${row.source}|${row.dataType}`;
  const targetBySignature = new Map(targetLibrary.map((row) => [librarySignature(row), row]));

  /** The library row the copy should link for this field, or nothing when it has to own one. */
  const sharedTargetFor = (row: TSourceEmbeddedLinks[number]["embeddedData"]) => {
    if (row.key === null) return undefined;
    return isSameWorkspace ? row : targetBySignature.get(librarySignature(row));
  };

  return links.map(({ storageKey, embeddedData: row }) => {
    const shared = sharedTargetFor(row);

    if (shared) {
      return {
        field: {
          id: shared.id,
          key: shared.key,
          name: shared.name,
          source: shared.source,
          dataType: shared.dataType,
          defaultValue: shared.defaultValue,
          locked: shared.locked,
        },
        link: { storageKey },
      };
    }

    return {
      field: {
        key: null,
        name: row.key ?? row.name,
        source: row.source,
        dataType: row.dataType,
        defaultValue: row.defaultValue,
        locked: row.locked,
      },
      link: { storageKey },
    };
  });
};

type TExistingSurvey = NonNullable<Awaited<ReturnType<typeof getExistingSurvey>>>;
type TCopiedTranslate = Awaited<ReturnType<typeof getTranslate>>;

const cloneOrNull = <
  T,
  TFallback extends typeof Prisma.JsonNull | typeof Prisma.DbNull = typeof Prisma.JsonNull,
>(
  value: T | null,
  fallback: TFallback = Prisma.JsonNull as TFallback
): T | TFallback => (value ? structuredClone(value) : fallback);

const resolveCopiedActionClassName = (
  actionClassName: string,
  existingNames: Set<string>,
  isSameWorkspace: boolean,
  t: TCopiedTranslate
): { name: string; hasNameConflict: boolean } => {
  const hasNameConflict = !isSameWorkspace && existingNames.has(actionClassName);
  if (!hasNameConflict) {
    return { name: actionClassName, hasNameConflict: false };
  }

  // Find a unique name by appending (copy), (copy 2), (copy 3), etc.
  let copyNumber = 1;
  let candidateName = `${actionClassName} ${t("common.duplicate_copy")}`;

  while (existingNames.has(candidateName)) {
    copyNumber++;
    candidateName = `${actionClassName} ${t("common.duplicate_copy_number", { copyNumber })}`;
  }

  return { name: candidateName, hasNameConflict: true };
};

const buildCopiedTriggerCreateInput = (
  trigger: TExistingSurvey["triggers"][number],
  existingActionClasses: {
    id: string;
    name: string;
    type: string;
    key: string | null;
    noCodeConfig: unknown;
  }[],
  targetWorkspaceId: string,
  isSameWorkspace: boolean,
  t: TCopiedTranslate
): Prisma.SurveyTriggerCreateWithoutSurveyInput => {
  if (trigger.actionClass.type === "code") {
    const existingActionClass = existingActionClasses.find((ac) => ac.key === trigger.actionClass.key);
    if (existingActionClass) {
      return { actionClass: { connect: { id: existingActionClass.id } } };
    }
  } else if (trigger.actionClass.type === "noCode") {
    const existingActionClass = existingActionClasses.find(
      (ac) => JSON.stringify(ac.noCodeConfig) === JSON.stringify(trigger.actionClass.noCodeConfig)
    );
    if (existingActionClass) {
      return { actionClass: { connect: { id: existingActionClass.id } } };
    }
  }

  if (isSameWorkspace) {
    return { actionClass: { connect: { id: trigger.actionClass.id } } };
  }

  const existingActionClassNames = new Set(existingActionClasses.map((ac) => ac.name));
  const { name: modifiedName, hasNameConflict } = resolveCopiedActionClassName(
    trigger.actionClass.name,
    existingActionClassNames,
    isSameWorkspace,
    t
  );

  const baseActionClassData = {
    name: modifiedName,
    workspace: { connect: { id: targetWorkspaceId } },
    description: trigger.actionClass.description,
    type: trigger.actionClass.type,
  };

  if (trigger.actionClass.type === "code") {
    return {
      actionClass: {
        connectOrCreate: {
          where: {
            key_workspaceId: {
              key: trigger.actionClass.key!,
              workspaceId: targetWorkspaceId,
            },
          },
          create: {
            ...baseActionClassData,
            key: trigger.actionClass.key,
          },
        },
      },
    };
  }

  const noCodeConfig = trigger.actionClass.noCodeConfig
    ? structuredClone(trigger.actionClass.noCodeConfig)
    : undefined;

  if (hasNameConflict) {
    return {
      actionClass: {
        create: {
          ...baseActionClassData,
          noCodeConfig,
        },
      },
    };
  }

  return {
    actionClass: {
      connectOrCreate: {
        where: {
          name_workspaceId: {
            name: trigger.actionClass.name,
            workspaceId: targetWorkspaceId,
          },
        },
        create: {
          ...baseActionClassData,
          noCodeConfig,
        },
      },
    },
  };
};

const resolveTargetWorkspaceForCopy = async (
  existingWorkspace: TWorkspaceWithLanguages,
  existingSurvey: TExistingSurvey,
  targetWorkspaceId: string,
  userId: string,
  isSameWorkspace: boolean
): Promise<TWorkspaceWithLanguages> => {
  if (isSameWorkspace) {
    return existingWorkspace;
  }

  const [, targetWorkspace] = await Promise.all([
    doesWorkspaceExist(targetWorkspaceId),
    getWorkspaceWithLanguages(targetWorkspaceId),
  ]);

  if (!targetWorkspace) throw new ResourceNotFoundError("Workspace", targetWorkspaceId);

  // The copy runs these scripts on the target workspace's link surveys, where no one with Manage
  // access has approved them, so carrying them over takes Manage there — as writing them would.
  await assertCanWriteCustomHeadScripts(
    { type: "user", id: userId },
    targetWorkspace.id,
    { customHeadScripts: existingSurvey.customHeadScripts },
    null
  );

  return targetWorkspace;
};

const buildCopiedSegmentInput = async (
  segment: NonNullable<TExistingSurvey["segment"]>,
  surveyId: string,
  targetWorkspaceId: string,
  isSameWorkspace: boolean
): Promise<Prisma.SurveyCreateInput["segment"]> => {
  if (segment.isPrivate) {
    return {
      create: {
        title: surveyId,
        isPrivate: true,
        filters: segment.filters,
        workspace: { connect: { id: targetWorkspaceId } },
      },
    };
  }

  if (isSameWorkspace) {
    return { connect: { id: segment.id } };
  }

  const existingSegmentInTargetEnvironment = await prisma.segment.findFirst({
    where: {
      title: segment.title,
      isPrivate: false,
      workspaceId: targetWorkspaceId,
    },
  });

  return {
    create: {
      title: existingSegmentInTargetEnvironment ? `${segment.title}-${Date.now()}` : segment.title,
      isPrivate: false,
      filters: segment.filters,
      workspace: { connect: { id: targetWorkspaceId } },
    },
  };
};

const buildCopiedLanguagesInput = (
  languages: TExistingSurvey["languages"],
  targetWorkspaceId: string
): Prisma.SurveyCreateInput["languages"] => {
  if (!languages || languages.length === 0) {
    return undefined;
  }

  return {
    create: languages.map((surveyLanguage) => ({
      language: {
        connectOrCreate: {
          where: {
            workspaceId_code: { code: surveyLanguage.language.code, workspaceId: targetWorkspaceId },
          },
          create: {
            code: surveyLanguage.language.code,
            alias: surveyLanguage.language.alias,
            workspaceId: targetWorkspaceId,
          },
        },
      },
      default: surveyLanguage.default,
      enabled: surveyLanguage.enabled,
    })),
  };
};

interface TBuildCopiedSurveyInput {
  existingSurvey: TExistingSurvey;
  newSurveyId: string;
  targetWorkspaceId: string;
  userId: string;
  isSameWorkspace: boolean;
  visibility: Awaited<ReturnType<typeof resolveSurveyCreationFacts>>["visibility"];
  copiedCustomCss: Awaited<ReturnType<typeof resolveCopiedSurveyCustomCss>>;
  copiedEmbeddedFields: TLinkedEmbeddedField[];
  existingActionClasses: {
    id: string;
    name: string;
    type: string;
    key: string | null;
    noCodeConfig: unknown;
  }[];
  existingQuotas: Awaited<ReturnType<typeof getQuotas>>;
  isQuotasAllowed: boolean;
  segmentInput: Prisma.SurveyCreateInput["segment"];
  t: TCopiedTranslate;
}

const buildCopiedSurveyCreateData = ({
  existingSurvey,
  newSurveyId,
  targetWorkspaceId,
  userId,
  isSameWorkspace,
  visibility,
  copiedCustomCss,
  copiedEmbeddedFields,
  existingActionClasses,
  existingQuotas,
  isQuotasAllowed,
  segmentInput,
  t,
}: TBuildCopiedSurveyInput): Prisma.SurveyCreateInput => {
  const {
    embeddedDataLinks: _embeddedDataLinks,
    customCss: _customCss,
    ...restExistingSurvey
  } = existingSurvey;

  const surveyData: Prisma.SurveyCreateInput = {
    ...restExistingSurvey,
    id: newSurveyId,
    name: `${existingSurvey.name} ${t("common.duplicate_copy")}`,
    type: existingSurvey.type,
    status: "draft",
    welcomeCard: structuredClone(existingSurvey.welcomeCard),
    // ENG-6782: the copy keeps every code; an older survey that never had any is coded here.
    blocks: fillSurveyBlockCodes(structuredClone(existingSurvey.blocks), {
      embeddedFields: copiedEmbeddedFields,
    }),
    endings: structuredClone(existingSurvey.endings),
    languages: buildCopiedLanguagesInput(existingSurvey.languages, targetWorkspaceId),
    triggers: {
      create: existingSurvey.triggers.map((trigger) =>
        buildCopiedTriggerCreateInput(trigger, existingActionClasses, targetWorkspaceId, isSameWorkspace, t)
      ),
    },
    workspace: { connect: { id: targetWorkspaceId } },
    creator: { connect: { id: userId } },
    owner: { connect: { id: userId } },
    visibility,
    ownershipInitialized: true,
    surveyClosedMessage: cloneOrNull(existingSurvey.surveyClosedMessage),
    singleUse: cloneOrNull(existingSurvey.singleUse),
    workspaceOverwrites: cloneOrNull(existingSurvey.workspaceOverwrites),
    styling: cloneOrNull(existingSurvey.styling),
    // Holds no ids, so it copies to another workspace as it is.
    showConditions: cloneOrNull(existingSurvey.showConditions, Prisma.DbNull),
    // Names this survey's own blocks, endings and fields, whose ids the copy keeps.
    startLogic: cloneOrNull(existingSurvey.startLogic, Prisma.DbNull),
    inlineTriggers: cloneOrNull(existingSurvey.inlineTriggers),
    // "replace" means "run only this survey's scripts, not the workspace's". In another workspace
    // that would silently switch off the target's own head scripts (analytics, consent), so the
    // copy keeps its scripts but adds them to the target's instead.
    customHeadScriptsMode: isSameWorkspace ? existingSurvey.customHeadScriptsMode : "add",
    ...(copiedCustomCss.customCss ? { customCss: copiedCustomCss.customCss } : {}),
    segment: segmentInput,
    followUps: {
      createMany: {
        data: existingSurvey.followUps.map((followUp) => ({
          name: followUp.name,
          trigger: followUp.trigger,
          action: followUp.action,
        })),
      },
    },
    quotas: {
      createMany: {
        data:
          isQuotasAllowed && existingQuotas.length > 0
            ? existingQuotas.map((quota) => ({
                name: quota.name,
                logic: quota.logic,
                limit: quota.limit,
                action: quota.action,
                endingCardId: quota.endingCardId,
                countPartialSubmissions: quota.countPartialSubmissions,
              }))
            : [],
      },
    },
  };

  if (surveyData.blocks) {
    const result = checkForInvalidMediaInBlocks(surveyData.blocks as unknown as TSurveyBlock[]);
    if (!result.ok) {
      throw new InvalidInputError(result.error.message);
    }
  }

  return surveyData;
};

const loadCopySourceResources = async (workspaceId: string, surveyId: string) => {
  const [existingWorkspaceCheck, existingWorkspace, existingSurvey, existingQuotas, organization] =
    await Promise.all([
      doesWorkspaceExist(workspaceId),
      getWorkspaceWithLanguages(workspaceId),
      getExistingSurvey(surveyId),
      getQuotas(surveyId),
      getOrganizationByWorkspaceId(workspaceId),
    ]);

  if (!existingWorkspaceCheck || !existingWorkspace) {
    throw new ResourceNotFoundError("Workspace", workspaceId);
  }
  if (!existingSurvey) throw new ResourceNotFoundError("Survey", surveyId);
  if (!organization) throw new ResourceNotFoundError("Organization", workspaceId);

  return { existingWorkspace, existingSurvey, existingQuotas, organization };
};

export const copySurveyToOtherWorkspace = async (
  workspaceId: string,
  surveyId: string,
  targetWorkspaceId: string,
  userId: string
) => {
  try {
    const isSameWorkspace = workspaceId === targetWorkspaceId;
    const { existingWorkspace, existingSurvey, existingQuotas, organization } = await loadCopySourceResources(
      workspaceId,
      surveyId
    );

    // ENG-6870: a copy keeps the source's targeting (it connects the public segment, or writes its filters
    // into a new one in the target), and the copier then reads the copy's responses, so the copier must
    // see every survey that targeting reads *in the workspace it lands in*. Checked against the target:
    // a stored filter can name an id that is foreign to the source but a hidden survey in the target.
    if (existingSurvey.segment) {
      await assertSegmentSurveyFiltersVisible(
        existingSurvey.segment.filters,
        targetWorkspaceId,
        await resolveSurveyActorContext({ type: "user", id: userId }, organization.id),
        isSameWorkspace && !existingSurvey.segment.isPrivate ? existingSurvey.segment.id : undefined
      );
    }

    const isQuotasAllowed = await getIsQuotasEnabled(organization.id);
    const targetWorkspace = await resolveTargetWorkspaceForCopy(
      existingWorkspace,
      existingSurvey,
      targetWorkspaceId,
      userId,
      isSameWorkspace
    );

    // Fetch existing action classes in target workspace for name conflict checks
    const existingActionClasses = !isSameWorkspace
      ? await prisma.actionClass.findMany({
          where: { workspaceId: targetWorkspace.id },
          select: { name: true, type: true, key: true, noCodeConfig: true, id: true },
        })
      : [];

    // ENG-3282: a copy is a new survey on every count — the target workspace's cap applies, and it is
    // owned by the person copying it, with the visibility a fresh creation in the target organization
    // would get. Neither is read from the source: `getExistingSurvey` selects no visibility column.
    await assertWorkspaceSurveyLimit(targetWorkspace.id);
    const targetOrganizationId = isSameWorkspace
      ? organization.id
      : ((await getOrganizationByWorkspaceId(targetWorkspace.id))?.id ?? null);
    if (!targetOrganizationId) throw new ResourceNotFoundError("Organization", targetWorkspace.id);
    const creationFacts = await resolveSurveyCreationFacts({
      actor: { type: "user", id: userId },
      organizationId: targetOrganizationId,
    });

    // ENG-2949: custom CSS is carried as source and processed for the destination, under the destination
    // organization's plan. A destination that may not add CSS still gets the copy — without the CSS, and
    // with a notice — and the source survey is only ever read.
    const copiedCustomCss = await resolveCopiedSurveyCustomCss({
      source: existingSurvey.customCss,
      destinationOrganizationId: targetOrganizationId,
      principal: userId,
    });
    const t = await getTranslate();

    // Zero rows is zero fields (ENG-2404): the migration that dropped the legacy columns gave every
    // survey still without links the rows its columns described, so there is nothing else to read.
    const copiedEmbeddedFields = await planCopiedEmbeddedFields(existingSurvey.embeddedDataLinks, {
      isSameWorkspace,
      targetWorkspaceId: targetWorkspace.id,
    });

    const newSurveyId = createId();
    const segmentInput = existingSurvey.segment
      ? await buildCopiedSegmentInput(
          existingSurvey.segment,
          newSurveyId,
          targetWorkspace.id,
          isSameWorkspace
        )
      : undefined;

    const surveyData = buildCopiedSurveyCreateData({
      existingSurvey,
      newSurveyId,
      targetWorkspaceId: targetWorkspace.id,
      userId,
      isSameWorkspace,
      visibility: creationFacts.visibility,
      copiedCustomCss,
      copiedEmbeddedFields,
      existingActionClasses,
      existingQuotas,
      isQuotasAllowed,
      segmentInput,
      t,
    });

    const newSurvey = await prisma.$transaction(
      async (tx) => {
        const createdSurvey = await tx.survey.create({
          data: surveyData,
          select: {
            id: true,
            workspaceId: true,
            segment: {
              select: {
                id: true,
              },
            },
            triggers: {
              select: {
                actionClass: {
                  select: {
                    id: true,
                    name: true,
                    workspaceId: true,
                  },
                },
              },
            },
            languages: {
              select: {
                language: {
                  select: {
                    code: true,
                  },
                },
              },
            },
          },
        });

        // ENG-1978: the copy carries the source survey's Embedded Data, so the new survey needs its
        // own rows and links. ENG-3228: from the plan built off the source's ROWS, which is what
        // lets a shared field stay shared — reading the legacy columns here silently localized every
        // one of them. `workspaceId` is read off the created row rather than the function's
        // `workspaceId` argument, which is the SOURCE workspace — a copy into a different workspace
        // must define its fields there.
        await reconcileEmbeddedData(tx, {
          surveyId: createdSurvey.id,
          workspaceId: createdSurvey.workspaceId,
          patch: { embeddedFields: copiedEmbeddedFields },
        });

        // The legacy keys this result has always carried (it is the audit log's `newObject`), derived
        // from the plan the rows were just written from, as every other read derives them.
        return {
          ...createdSurvey,
          ...toLegacyEmbeddedFields(linkedToDesiredEmbeddedFields(copiedEmbeddedFields)),
          // ENG-2949: why the copy has no custom CSS although its source had some. Absent otherwise.
          ...(copiedCustomCss.notice ? { customCssNotice: copiedCustomCss.notice } : {}),
        };
      },
      // This create was untransacted before ENG-1978, so wrapping it introduced Prisma's 5s
      // interactive-transaction ceiling where there had been none. It is the deepest of the
      // reconcile call sites (a `reconcileEmbeddedData(` grep enumerates them) — it clones blocks,
      // endings, the welcome card, Embedded Data, follow-ups and quotas, and resolves an action
      // class per trigger through `connectOrCreate` — so a large survey could plausibly reach it and
      // fail a copy that used to succeed. Matches the ceiling on `updateSurveyInternal` for the same
      // reason.
      { timeout: 20_000, maxWait: 10_000 }
    );

    return newSurvey;
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      logger.error(error, "Error copying survey to other workspace");
      throw new DatabaseError(error.message);
    }
    if (error instanceof WorkspaceSurveyLimitError) {
      throw new OperationNotAllowedError("The target workspace has reached its survey limit");
    }
    throw error;
  }
};

/** Count surveys in a workspace, optionally with the same filter as getSurveys (so total matches list). */
export const getSurveyCount = reactCache(
  async (
    workspaceId: string,
    filterCriteria: TSurveyFilterCriteria | undefined,
    actorContext: TSurveyActorContext,
    visibilityFilter?: TSurveyVisibilityFilter
  ): Promise<number> => {
    validateInputs([workspaceId, z.cuid2()]);
    try {
      const { AND: filterClauses } = buildWhereClause(filterCriteria);
      const surveyCount = await prisma.survey.count({
        where: {
          workspaceId,
          // ENG-3282: the same visibility clauses as the list, so the total counts exactly the set it pages.
          AND: [
            ...(Array.isArray(filterClauses) ? filterClauses : []),
            ...buildSurveyAccessWhere(actorContext, visibilityFilter),
          ],
        },
      });

      return surveyCount;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error(error, "Error getting survey count");
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);

/**
 * Every survey in the workspace, archived ones included. Filter-independent, so the list can tell an
 * empty workspace (onboarding) from a filter that matched nothing — and a count rather than a flag so
 * an optimistic delete can decrement it before the server answers.
 */
export const getWorkspaceSurveyCount = reactCache(
  async (workspaceId: string, actorContext: TSurveyActorContext): Promise<number> => {
    validateInputs([workspaceId, z.cuid2()]);
    try {
      // ENG-3282: surveys this caller can read, so a restricted survey is not countable by someone who
      // cannot see it (an existence oracle otherwise).
      return await prisma.survey.count({
        where: { workspaceId, AND: buildSurveyAccessWhere(actorContext) },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError) {
        logger.error(error, "Error counting the workspace's surveys");
        throw new DatabaseError(error.message);
      }

      throw error;
    }
  }
);
