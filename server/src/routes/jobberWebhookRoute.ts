import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { buildFallbackFingerprint, processWebhookEvent } from "../services/webhookProcessing";
import { getRawBodyString, normalizeHeaders, parseJsonBody } from "../services/webhookRequest";
import { verifyJobberSignature } from "../services/verification";
import type { AppRuntime } from "../services/runtime";

export function registerJobberWebhookRoute(
  app: FastifyInstance,
  getRuntime: () => AppRuntime | null,
) {
  app.post("/webhooks/jobber", handleJobberWebhook(getRuntime));
}

function handleJobberWebhook(getRuntime: () => AppRuntime | null) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const runtime = getRuntime();

    if (!runtime) {
      return reply.status(503).send({ message: "Runtime unavailable." });
    }

    const rawBody = getRawBodyString(request.body);
    const headers = normalizeHeaders(request.headers as Record<string, unknown>);

    if (
      runtime.config.environment === "production"
      && !verifyJobberSignature({
        rawBody,
        headers,
        secret: runtime.config.jobberWebhookSecret,
        signatureHeaderName: runtime.config.jobberSignatureHeader,
      })
    ) {
      return reply.status(401).send({ message: "Invalid Jobber signature." });
    }

    const parsedBody = parseJsonBody(rawBody) as Record<string, unknown>;
    const topic = readString(parsedBody.topic) ?? readString(parsedBody.eventType) ?? "unknown";
    const accountId = readString(parsedBody.accountId)
      ?? readString(parsedBody.account_id)
      ?? readString((parsedBody.data as Record<string, unknown> | undefined)?.accountId)
      ?? "unknown";
    const eventId = readString(parsedBody.id);
    const fingerprint = eventId
      ? `jobber:${eventId}`
      : buildFallbackFingerprint("jobber", rawBody);

    const result = await processWebhookEvent({
      runtime,
      provider: "jobber",
      rawBody,
      parsedBody,
      headers,
      fingerprint,
      queueMessage: {
        topic,
        accountId,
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

