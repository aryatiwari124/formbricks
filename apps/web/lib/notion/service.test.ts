import { afterEach, describe, expect, test, vi } from "vitest";
import { TIntegrationNotionConfig } from "@formbricks/types/integration/notion";

vi.mock("@/lib/constants", () => ({
  ENCRYPTION_KEY: "0".repeat(64),
}));

vi.mock("@/lib/crypto", () => ({
  symmetricDecrypt: vi.fn(() => "decrypted-notion-token"),
}));

vi.mock("../integration/service", () => ({
  getIntegrationByType: vi.fn(),
}));

const { writeData, getNotionDatabases } = await import("./service");
const { getIntegrationByType } = await import("../integration/service");

const mockConfig = {
  key: {
    access_token: "encrypted-token",
    bot_id: "bot_1",
    token_type: "bearer",
    duplicated_template_id: null,
    owner: { type: "workspace", workspace: true, user: null },
    workspace_icon: null,
    workspace_id: "ws_1",
    workspace_name: "Acme",
  },
  data: [],
} as TIntegrationNotionConfig;

describe("Notion service", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  test("writeData throws an error when Notion returns a non-ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({ code: "restricted_resource", message: "Insufficient permissions" }),
      })
    );

    await expect(writeData("db_1", { Name: { title: [] } }, mockConfig)).rejects.toThrow(
      "Notion API error (403): restricted_resource: Insufficient permissions"
    );
  });

  test("writeData resolves when Notion returns an ok response", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
      })
    );

    await expect(writeData("db_1", { Name: { title: [] } }, mockConfig)).resolves.toBeUndefined();
  });

  test("getNotionDatabases throws an error when Notion search fails", async () => {
    vi.mocked(getIntegrationByType).mockResolvedValue({
      id: "int_1",
      type: "notion",
      workspaceId: "ws_1",
      config: mockConfig,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
        statusText: "Unauthorized",
        json: async () => ({ code: "unauthorized", message: "API token is invalid." }),
      })
    );

    await expect(getNotionDatabases("ws_1")).rejects.toThrow(
      "Notion API error (401): unauthorized: API token is invalid."
    );
  });
});
