import { createHash } from "node:crypto";
import { deleteLocalEnvelope, writeLocalEnvelope } from "./archiveStorage";
import { buildS3Key } from "./archiveStorage";
import { deleteS3Object, putJsonToS3, sendQueueMessage } from "./aws";
import { buildInitialEventState, readEventState, writeEventState, type EventState } from "./eventState";
import type { DurableStage, QueueMessage, StoredLocation, WebhookEnvelope, WebhookProvider } from "./providers";
import type { AppRuntime } from "./runtime";

export async function processWebhookEvent(options: {
  runtime: AppRuntime;
  provider: WebhookProvider;
  queueMessage: QueueMessage;
  rawBody: string;
  parsedBody: unknown;
  headers: Record<string, string>;
  fingerprint: string;
  now?: Date;
}) {
  const now = options.now ?? new Date();
  const receivedAt = now.toISOString();
  const currentState = await readEventState(options.runtime.redis, options.fingerprint);

  if (currentState?.archived) {
    return { statusCode: 200 };
  }

  let queueDelivered = currentState?.queueDelivered ?? false;
  let queueFailed = false;

  if (!queueDelivered) {
    try {
      await sendQueueMessage(
        options.runtime.sqsClient,
        options.runtime.config.queueUrls[options.provider],
        options.queueMessage,
      );
      queueDelivered = true;
    }
    catch (error) {
      queueFailed = true;
      options.runtime.logger.error({
        provider: options.provider,
        fingerprint: options.fingerprint,
        err: error,
      }, "Failed to enqueue webhook message.");
    }
  }

  const archiveStage: DurableStage = queueDelivered ? "requests" : "queue-failed";
  const envelope: WebhookEnvelope = {
    provider: options.provider,
    receivedAt,
    headers: options.headers,
    rawBody: options.rawBody,
    parsedBody: options.parsedBody,
    queueMessage: options.queueMessage,
    eventFingerprint: options.fingerprint,
    failureStage: queueDelivered ? null : "queue-failed",
  };

  if (queueDelivered) {
    const archived = await archiveSuccessfulEvent({
      runtime: options.runtime,
      provider: options.provider,
      fingerprint: options.fingerprint,
      envelope,
      now,
      previousState: currentState,
    });

    if (archived) {
      return { statusCode: 200 };
    }

    return { statusCode: 200 };
  }

  const queueFailureSaved = await persistQueueFailure({
    runtime: options.runtime,
    provider: options.provider,
    fingerprint: options.fingerprint,
    envelope,
    now,
    previousState: currentState,
  });

  if (queueFailureSaved) {
    return { statusCode: 200 };
  }

  return {
    statusCode: queueFailed ? 500 : 200,
  };
}

export function buildFallbackFingerprint(provider: WebhookProvider, rawBody: string) {
  const digest = createHash("sha256").update(rawBody).digest("hex");
  return `${provider}:${digest}`;
}

async function archiveSuccessfulEvent(options: {
  runtime: AppRuntime;
  provider: WebhookProvider;
  fingerprint: string;
  envelope: WebhookEnvelope;
  now: Date;
  previousState: EventState | null;
}) {
  const requestsKey = buildS3Key(
    "requests",
    options.provider,
    options.envelope.receivedAt,
    options.fingerprint,
  );

  try {
    await putJsonToS3(options.runtime.s3Client, {
      bucket: options.runtime.config.webhookBucket,
      key: requestsKey,
      body: options.envelope,
    });

    await cleanupStoredLocation(options.runtime, options.previousState?.location ?? null);

    await writeEventState(options.runtime.redis, {
      provider: options.provider,
      fingerprint: options.fingerprint,
      status: "requests",
      queueDelivered: true,
      archived: true,
      attempts: options.previousState?.attempts ?? 0,
      nextAttemptAt: null,
      location: null,
      archivedKey: requestsKey,
      lastFailureStage: null,
      lastError: null,
      updatedAt: options.now.toISOString(),
    });

    return true;
  }
  catch (error) {
    options.runtime.logger.error({
      provider: options.provider,
      fingerprint: options.fingerprint,
      err: error,
    }, "Failed to archive webhook request to S3.");

    let nextLocation = getRecoverableS3Location(options.previousState?.location ?? null);

    if (!nextLocation) {
      nextLocation = await persistLocalEnvelope(options.runtime, {
        stage: "s3-failed",
        provider: options.provider,
        envelope: {
          ...options.envelope,
          failureStage: "s3-failed",
        },
      });
    }

    await writeEventState(options.runtime.redis, {
      ...(options.previousState ?? buildInitialEventState({
        provider: options.provider,
        fingerprint: options.fingerprint,
        status: "s3-failed",
        queueDelivered: true,
        archived: false,
        location: nextLocation,
        lastFailureStage: "s3-failed",
        lastError: stringifyError(error),
        nextAttemptAt: options.now.toISOString(),
        now: options.now,
      })),
      provider: options.provider,
      fingerprint: options.fingerprint,
      status: "s3-failed",
      queueDelivered: true,
      archived: false,
      location: nextLocation,
      archivedKey: null,
      lastFailureStage: "s3-failed",
      lastError: stringifyError(error),
      updatedAt: options.now.toISOString(),
    });

    return false;
  }
}

async function persistQueueFailure(options: {
  runtime: AppRuntime;
  provider: WebhookProvider;
  fingerprint: string;
  envelope: WebhookEnvelope;
  now: Date;
  previousState: EventState | null;
}) {
  const queueFailedEnvelope = {
    ...options.envelope,
    failureStage: "queue-failed" as const,
  };
  const failedKey = buildS3Key(
    "queue-failed",
    options.provider,
    queueFailedEnvelope.receivedAt,
    options.fingerprint,
  );

  try {
    await putJsonToS3(options.runtime.s3Client, {
      bucket: options.runtime.config.webhookBucket,
      key: failedKey,
      body: queueFailedEnvelope,
    });

    if (options.previousState?.location?.kind === "local") {
      await cleanupStoredLocation(options.runtime, options.previousState.location);
    }

    await writeEventState(options.runtime.redis, {
      ...(options.previousState ?? buildInitialEventState({
        provider: options.provider,
        fingerprint: options.fingerprint,
        status: "queue-failed",
        queueDelivered: false,
        archived: false,
        location: {
          kind: "s3",
          stage: "queue-failed",
          path: failedKey,
        },
        lastFailureStage: "queue-failed",
        lastError: "SQS send failed.",
        nextAttemptAt: options.now.toISOString(),
        now: options.now,
      })),
      provider: options.provider,
      fingerprint: options.fingerprint,
      status: "queue-failed",
      queueDelivered: false,
      archived: false,
      location: {
        kind: "s3",
        stage: "queue-failed",
        path: failedKey,
      },
      archivedKey: null,
      lastFailureStage: "queue-failed",
      lastError: "SQS send failed.",
      updatedAt: options.now.toISOString(),
    });

    return true;
  }
  catch (error) {
    options.runtime.logger.error({
      provider: options.provider,
      fingerprint: options.fingerprint,
      err: error,
    }, "Failed to save queue-failed webhook envelope to S3.");

    const nextLocation = await persistLocalEnvelope(options.runtime, {
      stage: "queue-failed",
      provider: options.provider,
      envelope: queueFailedEnvelope,
    });

    if (!nextLocation) {
      return false;
    }

    await writeEventState(options.runtime.redis, {
      ...(options.previousState ?? buildInitialEventState({
        provider: options.provider,
        fingerprint: options.fingerprint,
        status: "queue-failed",
        queueDelivered: false,
        archived: false,
        location: nextLocation,
        lastFailureStage: "queue-failed",
        lastError: stringifyError(error),
        nextAttemptAt: options.now.toISOString(),
        now: options.now,
      })),
      provider: options.provider,
      fingerprint: options.fingerprint,
      status: "queue-failed",
      queueDelivered: false,
      archived: false,
      location: nextLocation,
      archivedKey: null,
      lastFailureStage: "queue-failed",
      lastError: stringifyError(error),
      updatedAt: options.now.toISOString(),
    });

    return true;
  }
}

async function persistLocalEnvelope(
  runtime: AppRuntime,
  options: {
    stage: "queue-failed" | "s3-failed";
    provider: WebhookProvider;
    envelope: WebhookEnvelope;
  },
) {
  try {
    const filePath = await writeLocalEnvelope(runtime.config.localLogRoot, {
      stage: options.stage,
      provider: options.provider,
      envelope: options.envelope,
    });

    return {
      kind: "local",
      stage: options.stage,
      path: filePath,
    } satisfies StoredLocation;
  }
  catch (error) {
    runtime.logger.error({
      provider: options.provider,
      fingerprint: options.envelope.eventFingerprint,
      err: error,
    }, "Failed to save webhook envelope locally.");

    return null;
  }
}

async function cleanupStoredLocation(runtime: AppRuntime, location: StoredLocation | null) {
  if (!location) {
    return;
  }

  try {
    if (location.kind === "local") {
      await deleteLocalEnvelope(location.path);
      return;
    }

    await deleteS3Object(runtime.s3Client, {
      bucket: runtime.config.webhookBucket,
      key: location.path,
    });
  }
  catch (error) {
    runtime.logger.error({
      location,
      err: error,
    }, "Failed to clean up stored webhook envelope.");
  }
}

function getRecoverableS3Location(location: StoredLocation | null) {
  if (!location) {
    return null;
  }

  if (location.kind === "s3" && location.stage === "queue-failed") {
    return location;
  }

  return null;
}

function stringifyError(error: unknown) {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

