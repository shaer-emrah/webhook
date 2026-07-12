import Fastify from "fastify";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { healthRoutes } from "./routes/health/routes";
import { registerJobberWebhookRoute } from "./routes/jobberWebhookRoute";
import { registerStripeWebhookRoute } from "./routes/stripeWebhookRoute";
import { registerTwilioWebhookRoute } from "./routes/twilioWebhookRoute";
import type { AppRuntime } from "./services/runtime";
import { apiPrefix } from "./index";

export function createTestApp(options: {
  logger?: boolean;
  getRuntime: () => AppRuntime | null;
}) {
  const app = Fastify({
    logger: options.logger ?? false,
  });

  registerRawBodyParsers(app);
  app.register(healthRoutes, { prefix: apiPrefix });
  registerStripeWebhookRoute(app, options.getRuntime);
  registerTwilioWebhookRoute(app, options.getRuntime);
  registerJobberWebhookRoute(app, options.getRuntime);

  app.setNotFoundHandler(async (_, reply) => {
    return reply.status(404).send({ message: "Route not found." });
  });

  app.addHook("onClose", async () => {
    const activeRuntime = options.getRuntime();

    if (!activeRuntime) {
      return;
    }

    await activeRuntime.close();
  });

  return app;
}

function registerRawBodyParsers(app: FastifyInstance) {
  app.addContentTypeParser(/^application\/json(?:;.*)?$/, { parseAs: "buffer" }, (_request: FastifyRequest, body: Buffer, done: (error: Error | null, body?: Buffer) => void) => {
    done(null, body);
  });
  app.addContentTypeParser(/^application\/x-www-form-urlencoded(?:;.*)?$/, { parseAs: "buffer" }, (_request: FastifyRequest, body: Buffer, done: (error: Error | null, body?: Buffer) => void) => {
    done(null, body);
  });
}
