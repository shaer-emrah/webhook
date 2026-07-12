import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export function verifyStripeSignature(options: {
  rawBody: string;
  signatureHeader: string | undefined;
  secret: string;
  now?: Date;
  toleranceSeconds?: number;
}) {
  if (!options.signatureHeader || !options.secret) {
    return false;
  }

  const pieces = options.signatureHeader.split(",");
  let timestamp = "";
  const signatures: string[] = [];

  for (const piece of pieces) {
    const [key, value] = piece.split("=", 2);

    if (key === "t" && value) {
      timestamp = value;
      continue;
    }

    if (key === "v1" && value) {
      signatures.push(value);
    }
  }

  if (!timestamp || signatures.length === 0) {
    return false;
  }

  const expected = createHmac("sha256", options.secret)
    .update(`${timestamp}.${options.rawBody}`)
    .digest("hex");

  const now = options.now ?? new Date();
  const toleranceMs = (options.toleranceSeconds ?? 300) * 1000;
  const timestampMs = Number(timestamp) * 1000;

  if (!Number.isFinite(timestampMs) || Math.abs(now.getTime() - timestampMs) > toleranceMs) {
    return false;
  }

  return signatures.some((candidate) => safeCompare(candidate, expected));
}

export function verifyTwilioSignature(options: {
  rawBody: string;
  signatureHeader: string | undefined;
  authToken: string;
  publicUrl: string;
  contentType: string;
}) {
  if (!options.signatureHeader || !options.authToken) {
    return false;
  }

  const url = new URL(options.publicUrl);
  const signatureBase = buildTwilioSignatureBase({
    authToken: options.authToken,
    contentType: options.contentType,
    rawBody: options.rawBody,
    url,
  });

  if (!signatureBase) {
    return false;
  }

  const expected = createHmac("sha1", options.authToken)
    .update(signatureBase)
    .digest("base64");

  const bodySha = url.searchParams.get("bodySHA256");

  if (bodySha) {
    const actualBodySha = createHash("sha256").update(options.rawBody).digest("hex");

    if (!safeCompare(bodySha, actualBodySha)) {
      return false;
    }
  }

  return safeCompare(options.signatureHeader, expected);
}

export function verifyJobberSignature(options: {
  rawBody: string;
  headers: Record<string, string>;
  secret: string;
  signatureHeaderName: string;
}) {
  if (!options.secret) {
    return false;
  }

  const providedSignature = options.headers[options.signatureHeaderName.toLowerCase()]
    ?? options.headers["x-jobber-hmac-sha256"]
    ?? options.headers["x-jobber-signature"]
    ?? options.headers["jobber-signature"];

  if (!providedSignature) {
    return false;
  }

  const digestBuffer = createHmac("sha256", options.secret)
    .update(options.rawBody)
    .digest();
  const base64Signature = digestBuffer.toString("base64");
  const hexSignature = digestBuffer.toString("hex");

  return [
    base64Signature,
    hexSignature,
    `sha256=${hexSignature}`,
    `sha256=${base64Signature}`,
  ].some((candidate) => safeCompare(providedSignature, candidate));
}

function buildTwilioSignatureBase(options: {
  authToken: string;
  contentType: string;
  rawBody: string;
  url: URL;
}) {
  const isJsonRequest = options.contentType.includes("application/json");

  if (isJsonRequest) {
    return options.url.toString();
  }

  const params = new URLSearchParams(options.rawBody);
  const sortedEntries = [...params.entries()].sort(([left], [right]) => left.localeCompare(right));

  let payload = options.url.toString();

  for (const [key, value] of sortedEntries) {
    payload += `${key}${value}`;
  }

  return payload;
}

function safeCompare(left: string, right: string) {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);

  if (leftBuffer.length !== rightBuffer.length) {
    return false;
  }

  return timingSafeEqual(leftBuffer, rightBuffer);
}

