import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DurableStage, WebhookEnvelope, WebhookProvider } from "./providers";

export function getDefaultLocalLogRoot() {
  return fileURLToPath(new URL("../../webhook-logs", import.meta.url));
}

export function buildS3Key(
  stage: DurableStage,
  provider: WebhookProvider,
  receivedAt: string,
  fingerprint: string,
) {
  const [year, month, day] = receivedAt.slice(0, 10).split("-");
  return `${stage}/${provider}/${year}/${month}/${day}/${sanitizeFingerprint(fingerprint)}.json`;
}

export function buildLocalFilePath(
  localRoot: string,
  stage: Exclude<DurableStage, "requests">,
  provider: WebhookProvider,
  receivedAt: string,
  fingerprint: string,
) {
  const [year, month, day] = receivedAt.slice(0, 10).split("-");
  return path.join(localRoot, stage, provider, year, month, day, `${sanitizeFingerprint(fingerprint)}.json`);
}

export async function writeLocalEnvelope(
  localRoot: string,
  options: {
    stage: Exclude<DurableStage, "requests">;
    provider: WebhookProvider;
    envelope: WebhookEnvelope;
  },
) {
  const filePath = buildLocalFilePath(
    localRoot,
    options.stage,
    options.provider,
    options.envelope.receivedAt,
    options.envelope.eventFingerprint,
  );

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(options.envelope, null, 2), "utf8");
  return filePath;
}

export async function loadLocalEnvelope(filePath: string) {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw) as WebhookEnvelope;
}

export async function deleteLocalEnvelope(filePath: string) {
  await rm(filePath, { force: true });
}

export async function moveLocalEnvelope(
  filePath: string,
  options: {
    localRoot: string;
    stage: Exclude<DurableStage, "requests">;
    provider: WebhookProvider;
    receivedAt: string;
    fingerprint: string;
  },
) {
  const nextPath = buildLocalFilePath(
    options.localRoot,
    options.stage,
    options.provider,
    options.receivedAt,
    options.fingerprint,
  );

  await mkdir(path.dirname(nextPath), { recursive: true });
  await rename(filePath, nextPath);
  return nextPath;
}

export async function listLocalEnvelopeFiles(
  localRoot: string,
  options: {
    stage: Exclude<DurableStage, "requests">;
    provider: WebhookProvider;
  },
) {
  const root = path.join(localRoot, options.stage, options.provider);
  return walkFiles(root);
}

async function walkFiles(directory: string): Promise<string[]> {
  try {
    const entries = await readdir(directory, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        files.push(...await walkFiles(fullPath));
        continue;
      }

      if (entry.isFile() && entry.name.endsWith(".json")) {
        files.push(fullPath);
      }
    }

    return files;
  }
  catch (error) {
    if (isMissingDirectoryError(error)) {
      return [];
    }

    throw error;
  }
}

function sanitizeFingerprint(fingerprint: string) {
  return fingerprint.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

function isMissingDirectoryError(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

