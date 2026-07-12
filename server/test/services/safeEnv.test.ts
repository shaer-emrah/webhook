import assert from "node:assert/strict";
import test from "node:test";
import { createSafeEnv } from "../../src/safeEnv";

const validEnv = {
  ENVIRONMENT: "development",
  HOST: "0.0.0.0",
  PORT: "3026",
  PUBLIC_WEBHOOK_BASE_URL: "https://example.com",
  AWS_REGION: "us-east-1",
  AWS_ACCESS_KEY_ID: "key",
  AWS_SECRET_ACCESS_KEY: "secret",
  AWS_SQS_ENDPOINT: "http://localhost:9324",
  AWS_S3_ENDPOINT: "http://localhost:9000",
  AWS_S3_FORCE_PATH_STYLE: "true",
  S3_WEBHOOK_BUCKET: "shaer-webhooks",
  SQS_STRIPE_QUEUE_URL: "https://example.com/stripe",
  SQS_TWILIO_QUEUE_URL: "https://example.com/twilio",
  SQS_JOBBER_QUEUE_URL: "https://example.com/jobber",
  VALKEY_HOST: "localhost",
  VALKEY_PORT: "6379",
  VALKEY_PASSWORD: "password",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  TWILIO_AUTH_TOKEN: "twilio_test",
  JOBBER_WEBHOOK_SECRET: "jobber_test",
  JOBBER_WEBHOOK_SIGNATURE_HEADER: "x-jobber-hmac-sha256",
  RECOVERY_POLL_INTERVAL_MS: "60000",
};

test("createSafeEnv accepts the webhook environment", () => {
  const env = createSafeEnv(validEnv, { reporter: null });

  assert.equal(env.S3_WEBHOOK_BUCKET, "shaer-webhooks");
  assert.equal(env.SQS_JOBBER_QUEUE_URL, "https://example.com/jobber");
  assert.equal(env.VALKEY_PASSWORD, "password");
});

for (const key of [
  "ENVIRONMENT",
  "PUBLIC_WEBHOOK_BASE_URL",
  "AWS_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "S3_WEBHOOK_BUCKET",
  "SQS_STRIPE_QUEUE_URL",
  "SQS_TWILIO_QUEUE_URL",
  "SQS_JOBBER_QUEUE_URL",
  "VALKEY_PASSWORD",
] as const) {
  test(`createSafeEnv rejects when ${key} is missing`, () => {
    const env = { ...validEnv } as Record<string, string>;
    delete env[key];

    assert.throws(() => createSafeEnv(env, { reporter: null }));
  });
}

