import { z } from "zod";
import { ZContactAttributeKey } from "@formbricks/database/zod/contact-attribute-keys";

export const ZContactAttributeKeyIdSchema = z
  .cuid2()
  .meta({
    id: "contactAttributeKeyId",
    param: {
      name: "id",
      in: "path",
    },
  })
  .describe("The ID of the contact attribute key");

export const ZContactAttributeKeyUpdateSchema = ZContactAttributeKey.pick({
  name: true,
  description: true,
})
  .extend({
    name: z
      .string()
      .trim()
      .min(1, "Name cannot be empty")
      .max(255)
      .nullable()
      .meta({
        example: "Email Address",
      })
      .describe("Display name for the attribute"),
    description: z
      .string()
      .trim()
      .max(1000)
      .nullable()
      .meta({
        example: "The user's email address",
      })
      .describe("Description of the attribute"),
  })
  .strict()
  .meta({
    id: "contactAttributeKeyUpdate",
    description: "A contact attribute key to update. Key cannot be changed.",
  });

export type TContactAttributeKeyUpdateSchema = z.infer<typeof ZContactAttributeKeyUpdateSchema>;
