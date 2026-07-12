import { URLSearchParams } from "node:url";

export function getRawBodyString(body: unknown) {
  if (Buffer.isBuffer(body)) {
    return body.toString("utf8");
  }

  if (typeof body === "string") {
    return body;
  }

  if (body === undefined || body === null) {
    return "";
  }

  if (typeof body === "object") {
    return JSON.stringify(body);
  }

  return String(body);
}

export function parseJsonBody(rawBody: string) {
  if (!rawBody.trim()) {
    return {};
  }

  return JSON.parse(rawBody);
}

export function parseFormBody(rawBody: string) {
  const parsed = new URLSearchParams(rawBody);
  const output: Record<string, string> = {};

  for (const [key, value] of parsed.entries()) {
    output[key] = value;
  }

  return output;
}

export function normalizeHeaders(headers: Record<string, unknown>) {
  const normalized: Record<string, string> = {};

  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") {
      normalized[key.toLowerCase()] = value;
      continue;
    }

    if (Array.isArray(value)) {
      normalized[key.toLowerCase()] = value.join(",");
      continue;
    }
  }

  return normalized;
}

export function buildPublicRequestUrl(baseUrl: string, rawUrl: string) {
  const normalizedBase = baseUrl.replace(/\/+$/, "");
  const normalizedPath = rawUrl.startsWith("/") ? rawUrl : `/${rawUrl}`;
  return `${normalizedBase}${normalizedPath}`;
}

