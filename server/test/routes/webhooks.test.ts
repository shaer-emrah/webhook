import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { readEventState } from "../../src/services/eventState";
import { createTestApp } from "../../src/testApp";
import { createBlockedLocalRoot, createFakeS3Client, createFakeSqsClient, createTempLocalRoot, createTestRuntime } from "../helpers/fakes";

test("Stripe webhook archives successful requests and enqueues once", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_123", type: "invoice.paid", account: "acct_123" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: {
      "content-type": "application/json",
    },
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.sqsClient.messages.length, 1);
  assert.equal(runtime.s3Client.objects.size, 1);

  const stored = [...runtime.s3Client.objects.entries()][0];
  assert.match(stored[0], /requests\/stripe\//);
  assert.match(stored[1], /invoice\.paid/);

  await app.close();
});

test("Twilio webhook accepts form payloads and returns empty TwiML", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/twilio",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
    },
    payload: "MessageSid=SM123&MessageStatus=delivered",
  });

  assert.equal(response.statusCode, 200);
  assert.equal(response.body, "<Response></Response>");
  assert.equal(runtime.sqsClient.messages.length, 1);

  await app.close();
});

test("Jobber webhook archives successful requests and enqueues", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "jobber_evt_1", topic: "client.updated", accountId: "acct_1" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/jobber",
    headers: {
      "content-type": "application/json",
    },
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.sqsClient.messages.length, 1);
  assert.equal(runtime.s3Client.objects.size, 1);

  await app.close();
});

test("production routes reject invalid signatures", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot, environment: "production" });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });

  const stripeResponse = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ id: "evt_bad", type: "invoice.paid" }),
  });
  const twilioResponse = await app.inject({
    method: "POST",
    url: "/webhooks/twilio",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    payload: "MessageSid=SM123&MessageStatus=delivered",
  });
  const jobberResponse = await app.inject({
    method: "POST",
    url: "/webhooks/jobber",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify({ id: "jobber_evt_1", topic: "client.updated" }),
  });

  assert.equal(stripeResponse.statusCode, 401);
  assert.equal(twilioResponse.statusCode, 401);
  assert.equal(jobberResponse.statusCode, 401);
  assert.equal(runtime.sqsClient.messages.length, 0);

  await app.close();
});

test("Stripe returns 200 and stores queue-failed events in S3 when SQS fails", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({
    localLogRoot: localRoot,
    sqsClient: createFakeSqsClient({ fail: true }),
  });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_queue_fail", type: "invoice.paid" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.s3Client.objects.size, 1);
  const state = await readEventState(runtime.redis, "stripe:evt_queue_fail");
  assert.equal(state?.status, "queue-failed");
  assert.equal(state?.location?.kind, "s3");

  await app.close();
});

test("Stripe returns 200 and stores local s3-failed events when archiving fails", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({
    localLogRoot: localRoot,
    s3Client: createFakeS3Client({ failPutPrefixes: ["requests/stripe/"] }),
  });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_s3_fail", type: "invoice.paid" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.sqsClient.messages.length, 1);
  const state = await readEventState(runtime.redis, "stripe:evt_s3_fail");
  assert.equal(state?.status, "s3-failed");
  assert.equal(state?.location?.kind, "local");
  await access(state?.location?.path ?? "");

  await app.close();
});

test("Stripe returns 200 when local queue-failed fallback succeeds after SQS and S3 fail", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({
    localLogRoot: localRoot,
    sqsClient: createFakeSqsClient({ fail: true }),
    s3Client: createFakeS3Client({ failPutPrefixes: ["queue-failed/stripe/"] }),
  });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_local_queue_fail", type: "invoice.paid" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });

  assert.equal(response.statusCode, 200);
  const state = await readEventState(runtime.redis, "stripe:evt_local_queue_fail");
  assert.equal(state?.location?.kind, "local");
  assert.equal(state?.status, "queue-failed");

  await app.close();
});

test("Stripe returns 500 when SQS, S3, and local queue-failed fallback all fail", async () => {
  const localRoot = await createBlockedLocalRoot();
  const runtime = createTestRuntime({
    localLogRoot: localRoot,
    sqsClient: createFakeSqsClient({ fail: true }),
    s3Client: createFakeS3Client({ failPutPrefixes: ["queue-failed/stripe/"] }),
  });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_hard_fail", type: "invoice.paid" });

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });

  assert.equal(response.statusCode, 500);

  await app.close();
});

test("duplicate Stripe events do not enqueue again after archival", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = JSON.stringify({ id: "evt_duplicate", type: "invoice.paid" });

  const firstResponse = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });
  const secondResponse = await app.inject({
    method: "POST",
    url: "/webhooks/stripe",
    headers: { "content-type": "application/json" },
    payload,
  });

  assert.equal(firstResponse.statusCode, 200);
  assert.equal(secondResponse.statusCode, 200);
  assert.equal(runtime.sqsClient.messages.length, 1);

  await app.close();
});

test("Twilio validates production signatures when provided", async () => {
  const localRoot = await createTempLocalRoot();
  const runtime = createTestRuntime({ localLogRoot: localRoot, environment: "production" });
  const app = createTestApp({ logger: false, getRuntime: () => runtime });
  const payload = "MessageSid=SM999&MessageStatus=delivered";
  const url = "https://example.com/webhooks/twilio";
  const signature = createHmac("sha1", runtime.config.twilioAuthToken)
    .update(`${url}MessageSidSM999MessageStatusdelivered`)
    .digest("base64");

  const response = await app.inject({
    method: "POST",
    url: "/webhooks/twilio",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-twilio-signature": signature,
    },
    payload,
  });

  assert.equal(response.statusCode, 200);
  assert.equal(runtime.sqsClient.messages.length, 1);

  await app.close();
});
