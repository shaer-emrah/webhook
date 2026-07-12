import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { buildFallbackFingerprint, processWebhookEvent } from "../services/webhookProcessing";
import { buildPublicRequestUrl, getRawBodyString, normalizeHeaders, parseFormBody, parseJsonBody } from "../services/webhookRequest";
import { verifyTwilioSignature } from "../services/verification";
import type { AppRuntime } from "../services/runtime";

export function registerTwilioWebhookRoute(
  app: FastifyInstance,
  getRuntime: () => AppRuntime | null,
) {
  app.post("/webhooks/twilio", handleTwilioWebhook(getRuntime));
}

function handleTwilioWebhook(getRuntime: () => AppRuntime | null) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const runtime = getRuntime();

    if (!runtime) {
      return reply.status(503).type("text/xml").send("<Response></Response>");
    }

    const rawBody = getRawBodyString(request.body);
    const headers = normalizeHeaders(request.headers as Record<string, unknown>);
    const contentType = headers["content-type"] ?? "";

    if (
      runtime.config.environment === "production"
      && !verifyTwilioSignature({
        rawBody,
        signatureHeader: headers["x-twilio-signature"],
        authToken: runtime.config.twilioAuthToken,
        publicUrl: buildPublicRequestUrl(
          runtime.config.publicWebhookBaseUrl,
          request.raw.url ?? request.url,
        ),
        contentType,
      })
    ) {
      return reply.status(401).type("text/xml").send("<Response></Response>");
    }

    const parsedBody = contentType.includes("application/json")
      ? parseJsonBody(rawBody) as Record<string, unknown>
      : parseFormBody(rawBody);
    const messageSid = readString(parsedBody.MessageSid)
      ?? readString(parsedBody.SmsSid)
      ?? readString(parsedBody.EventSid);
    const fingerprint = messageSid ? `twilio:${messageSid}` : buildFallbackFingerprint("twilio", rawBody);

    const result = await processWebhookEvent({
      runtime,
      provider: "twilio",
      rawBody,
      parsedBody,
      headers,
      fingerprint,
      queueMessage: {
        eventType: readString(parsedBody.MessageStatus)
          ?? readString(parsedBody.SmsStatus)
          ?? readString(parsedBody.EventType)
          ?? "received",
        messageSid: messageSid ?? fingerprint,
        metadata: {
          fingerprint,
        },
      },
    });

    return reply.status(result.statusCode).type("text/xml").send("<Response></Response>");
  };
}

function readString(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

