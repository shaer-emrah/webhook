import { deleteLocalEnvelope, listLocalEnvelopeFiles, loadLocalEnvelope, moveLocalEnvelope } from "./archiveStorage";
import { buildS3Key } from "./archiveStorage";
import { copyS3Object, deleteS3Object, getJsonFromS3, listS3Keys, putJsonToS3, sendQueueMessage, type S3ClientLike, type SqsClientLike } from "./aws";
import { buildInitialEventState, getNextRetryDelayMs, isDueForRecovery, readEventState, writeEventState, type EventState, type RedisLike } from "./eventState";
import type { StoredLocation, WebhookEnvelope, WebhookProvider } from "./providers";
import { providers, type QueueUrls } from "./providers";

export type RecoveryJobHandle = {
  close(): Promise<void>;
};

export type RecoveryLogger = {
  info(payload: unknown, message?: string): void;
  error(payload: unknown, message?: string): void;
};

type RecoverySource = {
  kind: "local" | "s3";
  stage: "queue-failed" | "s3-failed";
  provider: WebhookProvider;
  path: string;
};

export function startRecoveryJob(options: {
  s3Client: S3ClientLike;
  sqsClient: SqsClientLike;
  redis: RedisLike;
  logger: RecoveryLogger;
  queueUrls: QueueUrls;
  webhookBucket: string;
  localLogRoot: string;
  pollIntervalMs: number;
}) {
  let closed = false;

  const run = async () => {
    if (closed) {
      return;
    }

    try {
      await runRecoveryPass(options);
    }
    catch (error) {
      options.logger.error({ err: error }, "Recovery job failed.");
    }
  };

  const interval = setInterval(() => {
    void run();
  }, options.pollIntervalMs);

  interval.unref();
  void run();

  return {
    async close() {
      closed = true;
      clearInterval(interval);
    },
  } satisfies RecoveryJobHandle;
}

export async function runRecoveryPass(options: {
  s3Client: S3ClientLike;
  sqsClient: SqsClientLike;
  redis: RedisLike;
  logger: RecoveryLogger;
  queueUrls: QueueUrls;
  webhookBucket: string;
  localLogRoot: string;
  now?: Date;
}) {
  const now = options.now ?? new Date();

  for (const provider of providers) {
    const localQueueFailed = await listLocalEnvelopeFiles(options.localLogRoot, {
      stage: "queue-failed",
      provider,
    });
    const localS3Failed = await listLocalEnvelopeFiles(options.localLogRoot, {
      stage: "s3-failed",
      provider,
    });
    const s3QueueFailed = await listS3Keys(options.s3Client, {
      bucket: options.webhookBucket,
      prefix: `queue-failed/${provider}/`,
    });

    for (const filePath of localQueueFailed) {
      await processRecoverySource(options, {
        kind: "local",
        stage: "queue-failed",
        provider,
        path: filePath,
      }, now);
    }

    for (const filePath of localS3Failed) {
      await processRecoverySource(options, {
        kind: "local",
        stage: "s3-failed",
        provider,
        path: filePath,
      }, now);
    }

    for (const key of s3QueueFailed) {
      await processRecoverySource(options, {
        kind: "s3",
        stage: "queue-failed",
        provider,
        path: key,
      }, now);
    }
  }
}

async function processRecoverySource(
  options: {
    s3Client: S3ClientLike;
    sqsClient: SqsClientLike;
    redis: RedisLike;
    logger: RecoveryLogger;
    queueUrls: QueueUrls;
    webhookBucket: string;
    localLogRoot: string;
  },
  source: RecoverySource,
  now: Date,
) {
  const envelope = await loadEnvelopeFromSource(options, source);
  const state = await readEventState(options.redis, envelope.eventFingerprint)
    ?? buildInitialRecoveryState(source, envelope, now);

  if (state.archived) {
    await cleanupSource(options, source);
    return;
  }

  if (state.location && (state.location.kind !== source.kind || state.location.path !== source.path)) {
    await cleanupSource(options, source);
    return;
  }

  if (!isDueForRecovery(state, now)) {
    return;
  }

  let queueDelivered = state.queueDelivered;

  try {
    if (!queueDelivered) {
      await sendQueueMessage(options.sqsClient, options.queueUrls[source.provider], envelope.queueMessage);
      queueDelivered = true;
    }

    const requestsKey = buildS3Key(
      "requests",
      source.provider,
      envelope.receivedAt,
      envelope.eventFingerprint,
    );

    await putJsonToS3(options.s3Client, {
      bucket: options.webhookBucket,
      key: requestsKey,
      body: {
        ...envelope,
        failureStage: null,
      },
    });

    await cleanupSource(options, source);
    await writeEventState(options.redis, {
      provider: source.provider,
      fingerprint: envelope.eventFingerprint,
      status: "requests",
      queueDelivered: true,
      archived: true,
      attempts: state.attempts,
      nextAttemptAt: null,
      location: null,
      archivedKey: requestsKey,
      lastFailureStage: null,
      lastError: null,
      updatedAt: now.toISOString(),
    });
  }
  catch (error) {
    const attempts = state.attempts + 1;
    const nextDelayMs = getNextRetryDelayMs(attempts);

    if (queueDelivered && source.kind === "local" && source.stage === "queue-failed") {
      source = {
        ...source,
        stage: "s3-failed",
        path: await moveLocalEnvelope(source.path, {
          localRoot: options.localLogRoot,
          stage: "s3-failed",
          provider: source.provider,
          receivedAt: envelope.receivedAt,
          fingerprint: envelope.eventFingerprint,
        }),
      };
    }

    if (!nextDelayMs) {
      const exhaustedLocation = await moveSourceToExhausted(options, source, envelope);
      await writeEventState(options.redis, {
        provider: source.provider,
        fingerprint: envelope.eventFingerprint,
        status: "exhausted",
        queueDelivered,
        archived: false,
        attempts,
        nextAttemptAt: null,
        location: exhaustedLocation,
        archivedKey: null,
        lastFailureStage: "exhausted",
        lastError: stringifyError(error),
        updatedAt: now.toISOString(),
      });
      return;
    }

    await writeEventState(options.redis, {
      provider: source.provider,
      fingerprint: envelope.eventFingerprint,
      status: queueDelivered ? "s3-failed" : "queue-failed",
      queueDelivered,
      archived: false,
      attempts,
      nextAttemptAt: new Date(now.getTime() + nextDelayMs).toISOString(),
      location: {
        kind: source.kind,
        stage: source.stage,
        path: source.path,
      },
      archivedKey: null,
      lastFailureStage: queueDelivered ? "s3-failed" : "queue-failed",
      lastError: stringifyError(error),
      updatedAt: now.toISOString(),
    });

    options.logger.error({
      provider: source.provider,
      fingerprint: envelope.eventFingerprint,
      attempts,
      err: error,
    }, "Recovery attempt failed.");
  }
}

async function loadEnvelopeFromSource(
  options: {
    s3Client: S3ClientLike;
    webhookBucket: string;
  },
  source: RecoverySource,
) {
  if (source.kind === "local") {
    return loadLocalEnvelope(source.path);
  }

  return getJsonFromS3<WebhookEnvelope>(options.s3Client, {
    bucket: options.webhookBucket,
    key: source.path,
  });
}

function buildInitialRecoveryState(source: RecoverySource, envelope: WebhookEnvelope, now: Date) {
  return buildInitialEventState({
    provider: source.provider,
    fingerprint: envelope.eventFingerprint,
    status: source.stage,
    queueDelivered: source.stage === "s3-failed",
    archived: false,
    location: {
      kind: source.kind,
      stage: source.stage,
      path: source.path,
    },
    lastFailureStage: source.stage,
    nextAttemptAt: now.toISOString(),
    now,
  });
}

async function cleanupSource(
  options: {
    s3Client: S3ClientLike;
    webhookBucket: string;
  },
  source: RecoverySource,
) {
  if (source.kind === "local") {
    await deleteLocalEnvelope(source.path);
    return;
  }

  await deleteS3Object(options.s3Client, {
    bucket: options.webhookBucket,
    key: source.path,
  });
}

async function moveSourceToExhausted(
  options: {
    s3Client: S3ClientLike;
    webhookBucket: string;
    localLogRoot: string;
  },
  source: RecoverySource,
  envelope: WebhookEnvelope,
) {
  if (source.kind === "local") {
    const path = await moveLocalEnvelope(source.path, {
      localRoot: options.localLogRoot,
      stage: "exhausted",
      provider: source.provider,
      receivedAt: envelope.receivedAt,
      fingerprint: envelope.eventFingerprint,
    });

    return {
      kind: "local",
      stage: "exhausted",
      path,
    } satisfies StoredLocation;
  }

  const exhaustedKey = buildS3Key(
    "exhausted",
    source.provider,
    envelope.receivedAt,
    envelope.eventFingerprint,
  );

  await copyS3Object(options.s3Client, {
    bucket: options.webhookBucket,
    fromKey: source.path,
    toKey: exhaustedKey,
  });
  await deleteS3Object(options.s3Client, {
    bucket: options.webhookBucket,
    key: source.path,
  });

  return {
    kind: "s3",
    stage: "exhausted",
    path: exhaustedKey,
  } satisfies StoredLocation;
}

function stringifyError(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

