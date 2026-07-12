import { bool, cleanEnv, num, str } from "envalid";
import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

dotenv.config({
  path: fileURLToPath(new URL("../../.env", import.meta.url)),
  quiet: true,
});

const safeEnvSpec = {
  HOST: str({ default: "localhost" }),
  PORT: num({ default: 3026 }),
  PUBLIC_WEBHOOK_BASE_URL: str(),
  ENVIRONMENT: str({ choices: ["development", "production"] }),

  AWS_REGION: str(),
  AWS_ACCESS_KEY_ID: str(),
  AWS_SECRET_ACCESS_KEY: str(),
  AWS_SQS_ENDPOINT: str({ default: "" }),
  AWS_S3_ENDPOINT: str({ default: "" }),
  AWS_S3_FORCE_PATH_STYLE: bool({ default: false }),

  S3_WEBHOOK_BUCKET: str(),
  SQS_STRIPE_QUEUE_URL: str(),
  SQS_TWILIO_QUEUE_URL: str(),
  SQS_JOBBER_QUEUE_URL: str(),

  VALKEY_HOST: str({ default: "localhost" }),
  VALKEY_PORT: num({ default: 6379 }),
  VALKEY_PASSWORD: str(),

  STRIPE_WEBHOOK_SECRET: str({ default: "" }),
  TWILIO_AUTH_TOKEN: str({ default: "" }),
  JOBBER_WEBHOOK_SECRET: str({ default: "" }),
  JOBBER_WEBHOOK_SIGNATURE_HEADER: str({ default: "x-jobber-hmac-sha256" }),

  RECOVERY_POLL_INTERVAL_MS: num({ default: 60_000 }),
};

export function createSafeEnv(
  env: Record<string, string | undefined>,
  options: Record<string, unknown> = {},
) {
  return cleanEnv(env, safeEnvSpec, options as never);
}

export const safeEnv = createSafeEnv(process.env as Record<string, string | undefined>);
