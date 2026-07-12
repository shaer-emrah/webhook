import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { SendMessageCommand } from "@aws-sdk/client-sqs";
import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { RedisLike } from "../../src/services/eventState";
import type { AppRuntime, RuntimeConfig } from "../../src/services/runtime";

export function createMemoryRedis() {
  const store = new Map<string, string>();

  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async set(key: string, value: string) {
      store.set(key, value);
      return "OK";
    },
    async del(key: string) {
      store.delete(key);
      return 1;
    },
    async quit() {
      store.clear();
    },
    store,
  } satisfies RedisLike & { store: Map<string, string> };
}

export function createFakeS3Client(options: {
  failPutPrefixes?: string[];
  failCopyPrefixes?: string[];
  failHeadBucket?: boolean;
} = {}) {
  const buckets = new Set<string>();
  const objects = new Map<string, string>();

  return {
    buckets,
    objects,
    async send(command: unknown) {
      if (command instanceof HeadBucketCommand) {
        if (options.failHeadBucket || !buckets.has(command.input.Bucket ?? "")) {
          const error = new Error("NoSuchBucket") as Error & { name: string };
          error.name = "NoSuchBucket";
          throw error;
        }

        return {};
      }

      if (command instanceof CreateBucketCommand) {
        if (command.input.Bucket) {
          buckets.add(command.input.Bucket);
        }

        return {};
      }

      if (command instanceof PutObjectCommand) {
        const bucket = command.input.Bucket ?? "";
        const key = command.input.Key ?? "";

        if (options.failPutPrefixes?.some((prefix) => key.startsWith(prefix))) {
          throw new Error(`Put failed for ${key}`);
        }

        buckets.add(bucket);
        objects.set(`${bucket}/${key}`, String(command.input.Body ?? ""));
        return {};
      }

      if (command instanceof GetObjectCommand) {
        const bucket = command.input.Bucket ?? "";
        const key = command.input.Key ?? "";
        const body = objects.get(`${bucket}/${key}`);

        if (body === undefined) {
          throw new Error(`Missing object ${key}`);
        }

        return {
          Body: {
            async transformToString() {
              return body;
            },
          },
        };
      }

      if (command instanceof ListObjectsV2Command) {
        const bucket = command.input.Bucket ?? "";
        const prefix = command.input.Prefix ?? "";
        const keys = [...objects.keys()]
          .filter((fullKey) => fullKey.startsWith(`${bucket}/${prefix}`))
          .map((fullKey) => ({ Key: fullKey.slice(bucket.length + 1) }));

        return { Contents: keys };
      }

      if (command instanceof DeleteObjectCommand) {
        const bucket = command.input.Bucket ?? "";
        const key = command.input.Key ?? "";
        objects.delete(`${bucket}/${key}`);
        return {};
      }

      if (command instanceof CopyObjectCommand) {
        const bucket = command.input.Bucket ?? "";
        const key = command.input.Key ?? "";

        if (options.failCopyPrefixes?.some((prefix) => key.startsWith(prefix))) {
          throw new Error(`Copy failed for ${key}`);
        }

        const copySource = command.input.CopySource ?? "";
        const source = decodeURIComponent(copySource);
        const body = objects.get(source);

        if (body === undefined) {
          throw new Error(`Missing copy source ${source}`);
        }

        objects.set(`${bucket}/${key}`, body);
        return {};
      }

      throw new Error(`Unsupported S3 command ${(command as { constructor?: { name?: string } }).constructor?.name ?? "unknown"}`);
    },
    destroy() {},
  };
}

export function createFakeSqsClient(options: {
  fail?: boolean;
  failMessagesContaining?: string[];
} = {}) {
  const messages: Array<{ queueUrl: string; body: string }> = [];

  return {
    messages,
    async send(command: unknown) {
      if (!(command instanceof SendMessageCommand)) {
        throw new Error(`Unsupported SQS command ${(command as { constructor?: { name?: string } }).constructor?.name ?? "unknown"}`);
      }

      const body = command.input.MessageBody ?? "";

      if (options.fail || options.failMessagesContaining?.some((item) => body.includes(item))) {
        throw new Error("SQS send failed");
      }

      messages.push({
        queueUrl: command.input.QueueUrl ?? "",
        body,
      });

      return {};
    },
    destroy() {},
  };
}

export async function createTempLocalRoot() {
  return mkdtemp(path.join(os.tmpdir(), "webhook-logs-"));
}

export async function createBlockedLocalRoot() {
  const root = await mkdtemp(path.join(os.tmpdir(), "webhook-blocked-"));
  const filePath = path.join(root, "blocked");
  await writeFile(filePath, "blocked", "utf8");
  return filePath;
}

export function createTestRuntime(options: {
  environment?: "development" | "production";
  s3Client?: ReturnType<typeof createFakeS3Client>;
  sqsClient?: ReturnType<typeof createFakeSqsClient>;
  redis?: ReturnType<typeof createMemoryRedis>;
  localLogRoot: string;
}) {
  const s3Client = options.s3Client ?? createFakeS3Client();
  const sqsClient = options.sqsClient ?? createFakeSqsClient();
  const redis = options.redis ?? createMemoryRedis();
  const config: RuntimeConfig = {
    environment: options.environment ?? "development",
    publicWebhookBaseUrl: "https://example.com",
    webhookBucket: "shaer-webhooks",
    queueUrls: {
      stripe: "https://example.com/stripe",
      twilio: "https://example.com/twilio",
      jobber: "https://example.com/jobber",
    },
    localLogRoot: options.localLogRoot,
    pollIntervalMs: 60_000,
    stripeWebhookSecret: "whsec_test",
    twilioAuthToken: "twilio_test",
    jobberWebhookSecret: "jobber_test",
    jobberSignatureHeader: "x-jobber-hmac-sha256",
  };

  return {
    s3Client,
    sqsClient,
    redis,
    logger: {
      info() {},
      warn() {},
      error() {},
    },
    config,
    async close() {},
  } satisfies AppRuntime;
}

