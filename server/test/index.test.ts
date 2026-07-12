import assert from "node:assert/strict";
import test from "node:test";
import { app, setAppRuntime } from "../src/index";
import { createTestApp } from "../src/testApp";

test("app.close delegates shutdown to the runtime", async () => {
  const closed: string[] = [];

  setAppRuntime({
    s3Client: { async send() { throw new Error("not used"); }, destroy() {} },
    sqsClient: { async send() { throw new Error("not used"); }, destroy() {} },
    redis: { async get() { return null; }, async set() { return "OK"; }, async del() { return 1; }, async quit() {} },
    logger: { info() {}, warn() {}, error() {} },
    config: {
      environment: "development",
      publicWebhookBaseUrl: "https://example.com",
      webhookBucket: "shaer-webhooks",
      queueUrls: {
        stripe: "stripe",
        twilio: "twilio",
        jobber: "jobber",
      },
      localLogRoot: "/tmp",
      pollIntervalMs: 60_000,
      stripeWebhookSecret: "",
      twilioAuthToken: "",
      jobberWebhookSecret: "",
      jobberSignatureHeader: "x-jobber-hmac-sha256",
    },
    async close() {
      closed.push("runtime");
    },
  });

  await app.close();

  assert.deepEqual(closed, ["runtime"]);
  setAppRuntime(null);
});

test("test app close delegates shutdown to its injected runtime", async () => {
  const closed: string[] = [];
  const testApp = createTestApp({
    logger: false,
    getRuntime: () => ({
      s3Client: { async send() { throw new Error("not used"); }, destroy() {} },
      sqsClient: { async send() { throw new Error("not used"); }, destroy() {} },
      redis: { async get() { return null; }, async set() { return "OK"; }, async del() { return 1; }, async quit() {} },
      logger: { info() {}, warn() {}, error() {} },
      config: {
        environment: "development",
        publicWebhookBaseUrl: "https://example.com",
        webhookBucket: "shaer-webhooks",
        queueUrls: {
          stripe: "stripe",
          twilio: "twilio",
          jobber: "jobber",
        },
        localLogRoot: "/tmp",
        pollIntervalMs: 60_000,
        stripeWebhookSecret: "",
        twilioAuthToken: "",
        jobberWebhookSecret: "",
        jobberSignatureHeader: "x-jobber-hmac-sha256",
      },
      async close() {
        closed.push("runtime");
      },
    }),
  });

  await testApp.close();

  assert.deepEqual(closed, ["runtime"]);
});
