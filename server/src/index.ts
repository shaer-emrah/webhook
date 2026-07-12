import Fastify, { type FastifyInstance } from "fastify";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAppRuntime, type AppRuntime } from "./services/runtime";
import { healthRoutes } from "./routes/health/routes";
import { registerJobberWebhookRoute } from "./routes/jobberWebhookRoute";
import { registerStripeWebhookRoute } from "./routes/stripeWebhookRoute";
import { registerTwilioWebhookRoute } from "./routes/twilioWebhookRoute";
import { safeEnv } from "./safeEnv";

export const apiPrefix = "/api/v1";

let runtime: AppRuntime | null = null;
const getRuntime = () => runtime;

export const app = Fastify({
  logger: true,
});

registerRawBodyParsers(app);
app.register(healthRoutes, { prefix: apiPrefix });
registerStripeWebhookRoute(app, getRuntime);
registerTwilioWebhookRoute(app, getRuntime);
registerJobberWebhookRoute(app, getRuntime);

app.setNotFoundHandler(async (_, reply) => {
  return reply.status(404).send({ message: "Route not found." });
});

app.addHook("onClose", async () => {
  const activeRuntime = getRuntime();

  if (!activeRuntime) {
    return;
  }

  runtime = null;
  await activeRuntime.close();
});

export function setAppRuntime(nextRuntime: AppRuntime | null) {
  runtime = nextRuntime;
}

const entryFile = fileURLToPath(import.meta.url);

async function start() {
  try {
    runtime = await createAppRuntime();

    await app.listen({
      host: safeEnv.HOST,
      port: safeEnv.PORT,
    });
  }
  catch (error) {
    app.log.error({ err: error }, "Failed to start webhook server.");

    try {
      await app.close();
    }
    catch {
      runtime = null;
    }

    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === entryFile) {
  await start();
}

function registerRawBodyParsers(app: FastifyInstance) {
  app.addContentTypeParser(/^application\/json(?:;.*)?$/, { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser(/^application\/x-www-form-urlencoded(?:;.*)?$/, { parseAs: "buffer" }, (_request, body, done) => {
    done(null, body);
  });
}
