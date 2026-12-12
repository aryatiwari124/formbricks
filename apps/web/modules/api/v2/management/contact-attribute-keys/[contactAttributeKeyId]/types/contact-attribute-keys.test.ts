import { describe, expect, test } from "vitest";
import { createDocument } from "zod-openapi";
import { ZContactAttributeKeyIdSchema, ZContactAttributeKeyUpdateSchema } from "./contact-attribute-keys";

describe("ZContactAttributeKeyUpdateSchema", () => {
  test("accepts valid name and description and trims whitespace", () => {
    const parsed = ZContactAttributeKeyUpdateSchema.safeParse({
      name: "  Email Address  ",
      description: "  User email description  ",
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({
        name: "Email Address",
        description: "User email description",
      });
    }
  });

  test("accepts nullable name and description", () => {
    const parsed = ZContactAttributeKeyUpdateSchema.safeParse({
      name: null,
      description: null,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).toEqual({ name: null, description: null });
    }
  });

  test("rejects passing key even as an empty string", () => {
    const parsed = ZContactAttributeKeyUpdateSchema.safeParse({
      name: "this is email new",
      description: "Hey this is email new",
      key: "",
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.code).toBe("unrecognized_keys");
    }
  });

  test("rejects passing key or other unrecognized properties", () => {
    const withKey = ZContactAttributeKeyUpdateSchema.safeParse({
      name: "Email Address",
      description: "Desc",
      key: "email",
    });
    const withExtra = ZContactAttributeKeyUpdateSchema.safeParse({
      name: "Email Address",
      description: "Desc",
      workspaceId: "cl00000000000000000000001",
    });

    expect(withKey.success).toBe(false);
    expect(withExtra.success).toBe(false);
  });

  test("rejects empty or whitespace-only name strings", () => {
    expect(
      ZContactAttributeKeyUpdateSchema.safeParse({
        name: "",
        description: "Valid description",
      }).success
    ).toBe(false);

    expect(
      ZContactAttributeKeyUpdateSchema.safeParse({
        name: "   ",
        description: "Valid description",
      }).success
    ).toBe(false);
  });

  test("rejects name or description exceeding maximum length", () => {
    expect(
      ZContactAttributeKeyUpdateSchema.safeParse({
        name: "a".repeat(256),
        description: "Valid description",
      }).success
    ).toBe(false);

    expect(
      ZContactAttributeKeyUpdateSchema.safeParse({
        name: "Valid name",
        description: "a".repeat(1001),
      }).success
    ).toBe(false);
  });

  test("documents update schema without key and with additionalProperties false in OpenAPI", () => {
    const doc = createDocument({
      openapi: "3.1.0",
      info: { title: "Test", version: "1.0.0" },
      paths: {},
      components: {
        schemas: {
          contactAttributeKeyUpdate: ZContactAttributeKeyUpdateSchema,
        },
      },
    });

    const schema = doc.components?.schemas?.contactAttributeKeyUpdate;
    expect(schema).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: ["name", "description"],
      description: "A contact attribute key to update. Key cannot be changed.",
    });
    expect(schema).not.toHaveProperty("properties.key");
  });
});

describe("ZContactAttributeKeyIdSchema", () => {
  test("validates cuid2 identifiers", () => {
    expect(ZContactAttributeKeyIdSchema.safeParse("cm0123456789abcdefghijklm").success).toBe(true);
    expect(ZContactAttributeKeyIdSchema.safeParse("").success).toBe(false);
    expect(ZContactAttributeKeyIdSchema.safeParse("not-a-cuid").success).toBe(false);
  });
});
