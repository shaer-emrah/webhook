import assert from "node:assert/strict";
import { access } from "node:fs/promises";
import test from "node:test";
import { buildS3Key, writeLocalEnvelope } from "../../src/services/archiveStorage";
import { putJsonToS3 } from "../../src/services/aws";
import { writeEventState } from "../../src/services/eventState";
import { runRecoveryPass } from "../../src/services/recoveryJob";
import { createFakeS3Client, createFakeSqsClient, createMemoryRedis, createTempLocalRoot } from "../helpers/fakes";

test("recovery replays local queue-failed items and archives them", async () => {
  const localRoot = await createTempLocalRoot();
  const redis = createMemoryRedis();
  const s3Client = createFakeS3Client();
  const sqsClient = createFakeSqsClient();
  const envelope = {
    provider: "stripe" as const,
    receivedAt: "2026-07-11T18:00:00.000Z",
    headers: {},
    rawBody: "{\"id\":\"evt_local\"}",
    parsedBody: { id: "evt_local", type: "invoice.paid" },
    queueMessage: { type: "invoice.paid", accountId: "platform", metadata: {} },
    eventFingerprint: "stripe:evt_local",
    failureStage: "queue-failed" as const,
  };

  const filePath = await writeLocalEnvelope(localRoot, {
    stage: "queue-failed",
    provider: "stripe",
    envelope,
  });

  await runRecoveryPass({
    s3Client,
    sqsClient,
    redis,
    logger: { info() {}, error() {} },
    queueUrls: {
      stripe: "stripe-url",
      twilio: "twilio-url",
      jobber: "jobber-url",
    },
    webhookBucket: "shaer-webhooks",
    localLogRoot: localRoot,
    now: new Date("2026-07-11T18:00:00.000Z"),
  });

  assert.equal(sqsClient.messages.length, 1);
  assert.equal(s3Client.objects.size, 1);
  await assert.rejects(access(filePath));
});

test("recovery uploads local s3-failed items without requeueing", async () => {
  const localRoot = await createTempLocalRoot();
  const redis = createMemoryRedis();
  const s3Client = createFakeS3Client();
  const sqsClient = createFakeSqsClient();
  const envelope = {
    provider: "stripe" as const,
    receivedAt: "2026-07-11T18:00:00.000Z",
    headers: {},
    rawBody: "{\"id\":\"evt_s3\"}",
    parsedBody: { id: "evt_s3", type: "invoice.paid" },
    queueMessage: { type: "invoice.paid", accountId: "platform", metadata: {} },
    eventFingerprint: "stripe:evt_s3",
    failureStage: "s3-failed" as const,
  };

  await writeLocalEnvelope(localRoot, {
    stage: "s3-failed",
    provider: "stripe",
    envelope,
  });

  await runRecoveryPass({
    s3Client,
    sqsClient,
    redis,
    logger: { info() {}, error() {} },
    queueUrls: {
      stripe: "stripe-url",
      twilio: "twilio-url",
      jobber: "jobber-url",
    },
    webhookBucket: "shaer-webhooks",
    localLogRoot: localRoot,
    now: new Date("2026-07-11T18:00:00.000Z"),
  });

  assert.equal(sqsClient.messages.length, 0);
  assert.equal(s3Client.objects.size, 1);
});

test("recovery replays S3 queue-failed items and moves them to requests", async () => {
  const localRoot = await createTempLocalRoot();
  const redis = createMemoryRedis();
  const s3Client = createFakeS3Client();
  const sqsClient = createFakeSqsClient();
  const envelope = {
    provider: "stripe" as const,
    receivedAt: "2026-07-11T18:00:00.000Z",
    headers: {},
    rawBody: "{\"id\":\"evt_s3_queue\"}",
    parsedBody: { id: "evt_s3_queue", type: "invoice.paid" },
    queueMessage: { type: "invoice.paid", accountId: "platform", metadata: {} },
    eventFingerprint: "stripe:evt_s3_queue",
    failureStage: "queue-failed" as const,
  };
  const key = buildS3Key("queue-failed", "stripe", envelope.receivedAt, envelope.eventFingerprint);

  await putJsonToS3(s3Client, {
    bucket: "shaer-webhooks",
    key,
    body: envelope,
  });

  await runRecoveryPass({
    s3Client,
    sqsClient,
    redis,
    logger: { info() {}, error() {} },
    queueUrls: {
      stripe: "stripe-url",
      twilio: "twilio-url",
      jobber: "jobber-url",
    },
    webhookBucket: "shaer-webhooks",
    localLogRoot: localRoot,
    now: new Date("2026-07-11T18:00:00.000Z"),
  });

  const keys = [...s3Client.objects.keys()];
  assert.equal(sqsClient.messages.length, 1);
  assert.equal(keys.length, 1);
  assert.match(keys[0], /requests\/stripe\//);
});

test("recovery exhausts events after the twentieth failed internal retry", async () => {
  const localRoot = await createTempLocalRoot();
  const redis = createMemoryRedis();
  const s3Client = createFakeS3Client({ failPutPrefixes: ["requests/stripe/"] });
  const sqsClient = createFakeSqsClient();
  const envelope = {
    provider: "stripe" as const,
    receivedAt: "2026-07-11T18:00:00.000Z",
    headers: {},
    rawBody: "{\"id\":\"evt_exhausted\"}",
    parsedBody: { id: "evt_exhausted", type: "invoice.paid" },
    queueMessage: { type: "invoice.paid", accountId: "platform", metadata: {} },
    eventFingerprint: "stripe:evt_exhausted",
    failureStage: "s3-failed" as const,
  };
  const localFile = await writeLocalEnvelope(localRoot, {
    stage: "s3-failed",
    provider: "stripe",
    envelope,
  });

  await writeEventState(redis, {
    provider: "stripe",
    fingerprint: envelope.eventFingerprint,
    status: "s3-failed",
    queueDelivered: true,
    archived: false,
    attempts: 19,
    nextAttemptAt: "2026-07-11T18:00:00.000Z",
    location: {
      kind: "local",
      stage: "s3-failed",
      path: localFile,
    },
    archivedKey: null,
    lastFailureStage: "s3-failed",
    lastError: "archive failed",
    updatedAt: "2026-07-11T17:00:00.000Z",
  });

  await runRecoveryPass({
    s3Client,
    sqsClient,
    redis,
    logger: { info() {}, error() {} },
    queueUrls: {
      stripe: "stripe-url",
      twilio: "twilio-url",
      jobber: "jobber-url",
    },
    webhookBucket: "shaer-webhooks",
    localLogRoot: localRoot,
    now: new Date("2026-07-11T18:00:00.000Z"),
  });

  const exhaustedPath = localFile.replace("/s3-failed/", "/exhausted/");
  await access(exhaustedPath);
});
