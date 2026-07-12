import Redis from "ioredis";
import { getDefaultLocalLogRoot } from "./archiveStorage";
import { createS3Client, createSqsClient, ensureBucketExists, type S3ClientLike, type SqsClientLike } from "./aws";
import { startRecoveryJob, type RecoveryJobHandle, type RecoveryLogger } from "./recoveryJob";
import type { QueueUrls } from "./providers";
import { safeEnv } from "../safeEnv";
import type { RedisLike } from "./eventState";

export type LoggerLike = RecoveryLogger & {
  warn(payload: unknown, message?: string): void;
};

export type RuntimeConfig = {
  environment: "development" | "production";
  publicWebhookBaseUrl: string;
  webhookBucket: string;
  queueUrls: QueueUrls;
  localLogRoot: string;
  pollIntervalMs: number;
  stripeWebhookSecret: string;
  twilioAuthToken: string;
  jobberWebhookSecret: string;
  jobberSignatureHeader: string;
};

export type AppRuntime = {
  s3Client: S3ClientLike;
  sqsClient: SqsClientLike;
  redis: RedisLike;
  logger: LoggerLike;
  config: RuntimeConfig;
  close(): Promise<void>;
};

export async function createAppRuntime(options: {
  s3Client?: S3ClientLike;
  sqsClient?: SqsClientLike;
  redis?: RedisLike;
  logger?: LoggerLike;
  config?: Partial<RuntimeConfig>;
  startJob?: typeof startRecoveryJob;
} = {}): Promise<AppRuntime> {
  const logger = options.logger ?? createConsoleLogger();
  const config = createRuntimeConfig(options.config);
  const s3Client = options.s3Client ?? createS3Client();
  const sqsClient = options.sqsClient ?? createSqsClient();
  const redis = options.redis ?? createRedisClient();
  const startJob = options.startJob ?? startRecoveryJob;
  let recoveryJob: RecoveryJobHandle | null = null;

  if (config.environment === "development") {
    await ensureBucketExists(s3Client, config.webhookBucket);
  }

  recoveryJob = startJob({
    s3Client,
    sqsClient,
    redis,
    logger,
    queueUrls: config.queueUrls,
    webhookBucket: config.webhookBucket,
    localLogRoot: config.localLogRoot,
    pollIntervalMs: config.pollIntervalMs,
  });

  return {
    s3Client,
    sqsClient,
    redis,
    logger,
    config,
    async close() {
      await recoveryJob?.close();
      await redis.quit?.();
      s3Client.destroy?.();
      sqsClient.destroy?.();
    },
  };
}

function createRuntimeConfig(overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    environment: overrides.environment ?? safeEnv.ENVIRONMENT,
    publicWebhookBaseUrl: overrides.publicWebhookBaseUrl ?? safeEnv.PUBLIC_WEBHOOK_BASE_URL,
    webhookBucket: overrides.webhookBucket ?? safeEnv.S3_WEBHOOK_BUCKET,
    queueUrls: overrides.queueUrls ?? {
      stripe: safeEnv.SQS_STRIPE_QUEUE_URL,
      twilio: safeEnv.SQS_TWILIO_QUEUE_URL,
      jobber: safeEnv.SQS_JOBBER_QUEUE_URL,
    },
    localLogRoot: overrides.localLogRoot ?? getDefaultLocalLogRoot(),
    pollIntervalMs: overrides.pollIntervalMs ?? safeEnv.RECOVERY_POLL_INTERVAL_MS,
    stripeWebhookSecret: overrides.stripeWebhookSecret ?? safeEnv.STRIPE_WEBHOOK_SECRET,
    twilioAuthToken: overrides.twilioAuthToken ?? safeEnv.TWILIO_AUTH_TOKEN,
    jobberWebhookSecret: overrides.jobberWebhookSecret ?? safeEnv.JOBBER_WEBHOOK_SECRET,
    jobberSignatureHeader: overrides.jobberSignatureHeader ?? safeEnv.JOBBER_WEBHOOK_SIGNATURE_HEADER,
  };
}

function createRedisClient() {
  return new Redis({
    host: safeEnv.VALKEY_HOST,
    port: safeEnv.VALKEY_PORT,
    password: safeEnv.VALKEY_PASSWORD,
  });
}

function createConsoleLogger(): LoggerLike {
  return {
    info(payload, message) {
      if (message) {
        console.info(message, payload);
        return;
      }

      console.info(payload);
    },
    warn(payload, message) {
      if (message) {
        console.warn(message, payload);
        return;
      }

      console.warn(payload);
    },
    error(payload, message) {
      if (message) {
        console.error(message, payload);
        return;
      }

      console.error(payload);
    },
  };
}

