import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { ok } from "@formbricks/types/error-handlers";
import { can } from "@/lib/authorization";
import { authenticateRequest } from "@/modules/api/v2/auth/authenticate-request";
import { PUT } from "./route";

vi.mock("@formbricks/database", () => ({
  prisma: {
    contactAttributeKey: {
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    contactAttribute: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@/modules/api/v2/auth/authenticate-request", () => ({
  authenticateRequest: vi.fn(),
}));

vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn(),
}));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEvent: vi.fn(async () => undefined),
}));

vi.mock("@/lib/authorization", () => ({
  can: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/contacts-api-guard", () => ({
  checkContactsEnabledApiV2: vi.fn(async () => null),
}));

const VALID_ID = "cm0123456789abcdefghijklm";

const customAttributeKey = {
  id: VALID_ID,
  key: "company_name",
  name: "Company Name",
  description: "Original description",
  workspaceId: "cm0123456789workspace0001",
  isUnique: false,
  type: "custom" as const,
  dataType: "string" as const,
  createdAt: new Date("2025-01-01T00:00:00.000Z"),
  updatedAt: new Date("2025-01-01T00:00:00.000Z"),
};

const buildPutRequest = (body: Record<string, unknown>) =>
  new NextRequest(`http://localhost/api/v2/management/contact-attribute-keys/${VALID_ID}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "x-api-key": "test-api-key",
    },
    body: JSON.stringify(body),
  });

describe("PUT /api/v2/management/contact-attribute-keys/[contactAttributeKeyId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(authenticateRequest).mockResolvedValue(
      ok({
        type: "apiKey",
        apiKeyId: "ak_1",
        organizationId: "org_1",
        organizationAccess: { accessControl: { read: false, write: false } },
        workspacePermissions: [{ workspaceId: customAttributeKey.workspaceId, permission: "manage" }],
      }) as never
    );
    vi.mocked(can).mockResolvedValue(true);
    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValue(customAttributeKey);
    vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
  });

  test("returns 422 when key is passed in the body (including empty key)", async () => {
    const response = await PUT(
      buildPutRequest({
        name: "this is email new",
        description: "Hey this is email new",
        key: "",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );

    expect(response.status).toBe(422);
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("returns 422 when name is an empty or whitespace string", async () => {
    const response = await PUT(
      buildPutRequest({
        name: "   ",
        description: "Updated description",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );

    expect(response.status).toBe(422);
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("returns 409 when update hits a Prisma unique constraint violation", async () => {
    vi.mocked(prisma.contactAttributeKey.update).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "7.10.0",
      })
    );

    const response = await PUT(
      buildPutRequest({
        name: "Updated Name",
        description: "Updated description",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );

    expect(response.status).toBe(409);
  });

  test("returns 404 when the contact attribute key is not found", async () => {
    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValueOnce(null);

    const response = await PUT(
      buildPutRequest({
        name: "Updated Name",
        description: "Updated description",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );

    expect(response.status).toBe(404);
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("returns 400 when attempting to update a default or unique key", async () => {
    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValueOnce({
      ...customAttributeKey,
      type: "default",
    });

    const defaultResponse = await PUT(
      buildPutRequest({
        name: "Updated Name",
        description: "Updated description",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );
    expect(defaultResponse.status).toBe(400);

    vi.mocked(prisma.contactAttributeKey.findUnique).mockResolvedValueOnce({
      ...customAttributeKey,
      isUnique: true,
    });

    const uniqueResponse = await PUT(
      buildPutRequest({
        name: "Updated Name",
        description: "Updated description",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );
    expect(uniqueResponse.status).toBe(400);
    expect(prisma.contactAttributeKey.update).not.toHaveBeenCalled();
  });

  test("returns 200 and updates trimmed name and description on valid request", async () => {
    const updated = {
      ...customAttributeKey,
      name: "Updated Name",
      description: "Updated description",
    };
    vi.mocked(prisma.contactAttributeKey.update).mockResolvedValueOnce(updated);

    const response = await PUT(
      buildPutRequest({
        name: "  Updated Name  ",
        description: "  Updated description  ",
      }),
      { params: Promise.resolve({ contactAttributeKeyId: VALID_ID }) }
    );

    expect(response.status).toBe(200);
    expect(prisma.contactAttributeKey.update).toHaveBeenCalledWith({
      where: { id: VALID_ID },
      data: {
        name: "Updated Name",
        description: "Updated description",
      },
    });
  });
});
