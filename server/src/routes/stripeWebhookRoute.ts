import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { buildFallbackFingerprint, processWebhookEvent } from "../services/webhookProcessing";
import { getRawBodyString, normalizeHeaders, parseJsonBody } from "../services/webhookRequest";
import { verifyStripeSignature } from "../services/verification";
import type { AppRuntime } from "../services/runtime";

export function registerStripeWebhookRoute(
  app: FastifyInstance,
  getRuntime: () => AppRuntime | null,
) {
  app.post("/webhooks/stripe", handleStripeWebhook(getRuntime));
}

function handleStripeWebhook(getRuntime: () => AppRuntime | null) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const runtime = getRuntime();

    if (!runtime) {
      return reply.status(503).send({ message: "Runtime unavailable." });
    }

    const rawBody = getRawBodyString(request.body);
    const headers = normalizeHeaders(request.headers as Record<string, unknown>);

    if (
      runtime.config.environment === "production"
      && !verifyStripeSignature({
        rawBody,
        signatureHeader: headers["stripe-signature"],
        secret: runtime.config.stripeWebhookSecret,
      })
    ) {
      return reply.status(401).send({ message: "Invalid Stripe signature." });
    }

    const parsedBody = parseJsonBody(rawBody) as Record<string, unknown>;
    const eventId = readString(parsedBody.id);
    const fingerprint = eventId ? `stripe:${eventId}` : buildFallbackFingerprint("stripe", rawBody);

    const result = await processWebhookEvent({
      runtime,
      provider: "stripe",
      rawBody,
      parsedBody,
      headers,
      fingerprint,
      queueMessage: {
        type: readString(parsedBody.type) ?? "unknown",
        accountId: readString(parsedBody.account) ?? "platform",
        metadata: {
          eventId: eventId ?? null,
          fingerprint,
        },
      },
    });

    return reply.status(result.statusCode).send();
  };
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

