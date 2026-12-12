import { afterEach, describe, expect, test, vi } from "vitest";
import {
  TIntegrationAirtableConfigData,
  TIntegrationAirtableCredential,
} from "@formbricks/types/integration/airtable";

vi.mock("../constants", () => ({
  AIRTABLE_CLIENT_ID: "airtable-client",
  AIRTABLE_MESSAGE_LIMIT: 100000,
}));

vi.mock("../integration/service", () => ({
  createOrUpdateIntegration: vi.fn(),
  getIntegrationByType: vi.fn(),
}));

const { writeData } = await import("./service");

const key: TIntegrationAirtableCredential = {
  access_token: "at_token",
  refresh_token: "rt_token",
  expiry_date: "2099-01-01T00:00:00.000Z",
};

const configData = {
  baseId: "app_1",
  tableId: "tbl_1",
  tableName: "Responses",
  surveyId: "survey_1",
  surveyName: "Survey 1",
  elementIds: ["q1"],
  elements: "Q1",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
} as TIntegrationAirtableConfigData;

describe("Airtable service", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  test("writeData throws an error when adding records returns a non-ok Airtable response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tables: [{ id: "tbl_1", name: "Responses", fields: [{ id: "fld_1", name: "Q1" }] }],
        }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 403,
        statusText: "Forbidden",
        json: async () => ({ error: { type: "INVALID_PERMISSIONS", message: "Insufficient permissions" } }),
      });

    vi.stubGlobal("fetch", fetchMock);

    await expect(writeData(key, configData, ["Yes"], ["Q1"])).rejects.toThrow(
      "Airtable API error adding records (403): Insufficient permissions"
    );
  });

  test("writeData resolves when table fields exist and record creation succeeds", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          tables: [{ id: "tbl_1", name: "Responses", fields: [{ id: "fld_1", name: "Q1" }] }],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: "rec_1" }),
      });

    vi.stubGlobal("fetch", fetchMock);

    await expect(writeData(key, configData, ["Yes"], ["Q1"])).resolves.toBeUndefined();
  });
});
