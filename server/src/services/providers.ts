export const providers = ["stripe", "twilio", "jobber"] as const;

export type WebhookProvider = (typeof providers)[number];

export type QueueMessage =
  | {
    type: string;
    accountId: string;
    metadata: Record<string, unknown>;
  }
  | {
    eventType: string;
    messageSid: string;
    metadata: Record<string, unknown>;
  }
  | {
    topic: string;
    accountId: string;
    metadata: Record<string, unknown>;
  };

export type DurableStage = "requests" | "queue-failed" | "s3-failed" | "exhausted";

export type StoredLocation = {
  kind: "local" | "s3";
  stage: DurableStage;
  path: string;
};

export type WebhookEnvelope = {
  provider: WebhookProvider;
  receivedAt: string;
  headers: Record<string, string>;
  rawBody: string;
  parsedBody: unknown;
  queueMessage: QueueMessage;
  eventFingerprint: string;
  failureStage?: DurableStage | null;
};

export type QueueUrls = Record<WebhookProvider, string>;

