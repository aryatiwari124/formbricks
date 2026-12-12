import { TIntegrationNotionConfig, TIntegrationNotionDatabase } from "@formbricks/types/integration/notion";
import { ENCRYPTION_KEY } from "@/lib/constants";
import { symmetricDecrypt } from "@/lib/crypto";
import { getIntegrationByType } from "../integration/service";

const parseNotionError = async (res: Response): Promise<string> => {
  try {
    const body = (await res.json()) as { code?: unknown; message?: unknown };
    const code = typeof body?.code === "string" ? body.code : "";
    const message = typeof body?.message === "string" ? body.message : "";
    return [code, message].filter(Boolean).join(": ") || res.statusText;
  } catch {
    return res.statusText || "unknown error";
  }
};

const fetchPages = async (config: TIntegrationNotionConfig) => {
  const res = await fetch("https://api.notion.com/v1/search", {
    headers: getHeaders(config),
    method: "POST",
    body: JSON.stringify({
      page_size: 100,
      filter: {
        value: "database",
        property: "object",
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`Notion API error (${res.status}): ${await parseNotionError(res)}`);
  }

  return (await res.json()).results;
};

export const getNotionDatabases = async (workspaceId: string): Promise<TIntegrationNotionDatabase[]> => {
  let results: TIntegrationNotionDatabase[] = [];
  const notionIntegration = await getIntegrationByType(workspaceId, "notion");
  if (notionIntegration && notionIntegration.config?.key.bot_id) {
    results = await fetchPages(notionIntegration.config);
  }
  return results;
};

export const writeData = async (
  databaseId: string,
  properties: Record<string, Object>,
  config: TIntegrationNotionConfig
) => {
  const res = await fetch(`https://api.notion.com/v1/pages`, {
    headers: getHeaders(config),
    method: "POST",
    body: JSON.stringify({
      parent: {
        database_id: databaseId,
      },
      properties: properties,
    }),
  });

  if (!res.ok) {
    throw new Error(`Notion API error (${res.status}): ${await parseNotionError(res)}`);
  }
};

const getHeaders = (config: TIntegrationNotionConfig) => {
  const decryptedToken = symmetricDecrypt(config.key.access_token, ENCRYPTION_KEY!);
  return {
    Accept: "application/json",
    "Content-Type": "application/json",
    Authorization: `Bearer ${decryptedToken}`,
    "Notion-Version": "2022-06-28",
  };
};
