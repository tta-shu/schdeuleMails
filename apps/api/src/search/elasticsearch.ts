import { Client, errors } from "@elastic/elasticsearch";

export const emailSearchIndex =
  process.env.ELASTICSEARCH_INDEX?.trim() || "reachinbox-emails-v1";

let singleton: Client | null | undefined;

export function getElasticClient(): Client | null {
  if (singleton !== undefined) {
    return singleton;
  }

  const node = process.env.ELASTICSEARCH_URL?.trim();
  const apiKey = process.env.ELASTICSEARCH_API_KEY?.trim();
  if (!node && !apiKey) {
    singleton = null;
    return singleton;
  }
  if (!node || !apiKey) {
    throw new Error("Both ELASTICSEARCH_URL and ELASTICSEARCH_API_KEY are required");
  }

  singleton = new Client({ node, auth: { apiKey } });
  return singleton;
}

export async function ensureEmailSearchIndex(client: Client): Promise<void> {
  try {
    await client.indices.create({
      index: emailSearchIndex,
      mappings: {
        dynamic: false,
        properties: {
          id: { type: "keyword" },
          userId: { type: "keyword" },
          batchId: { type: "keyword" },
          senderId: { type: "keyword" },
          recipientEmail: {
            type: "text",
            fields: { keyword: { type: "keyword", ignore_above: 320 } },
          },
          subject: {
            type: "text",
            fields: { keyword: { type: "keyword", ignore_above: 512 } },
          },
          status: { type: "keyword" },
          scheduledAt: { type: "date" },
          sentAt: { type: "date" },
          createdAt: { type: "date" },
        },
      },
    });
  } catch (error) {
    if (
      error instanceof errors.ResponseError &&
      error.body?.error?.type === "resource_already_exists_exception"
    ) {
      return;
    }

    throw error;
  }
}

export type EmailSearchDocument = {
  id: string;
  userId: string;
  batchId: string;
  senderId: string;
  recipientEmail: string;
  subject: string;
  status: string;
  scheduledAt: string;
  sentAt: string | null;
  createdAt: string;
};

export async function indexEmailDocument(
  client: Client,
  document: EmailSearchDocument,
): Promise<void> {
  await client.index({
    index: emailSearchIndex,
    id: document.id,
    document,
  });
}
