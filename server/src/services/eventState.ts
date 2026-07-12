import type { DurableStage, StoredLocation, WebhookProvider } from "./providers";

const EVENT_STATE_TTL_SECONDS = 90 * 24 * 60 * 60;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

export type RedisLike = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ...args: unknown[]): Promise<unknown>;
  del(key: string): Promise<unknown>;
  quit?(): Promise<unknown>;
};

export type EventState = {
  provider: WebhookProvider;
  fingerprint: string;
  status: DurableStage;
  queueDelivered: boolean;
  archived: boolean;
  attempts: number;
  nextAttemptAt: string | null;
  location: StoredLocation | null;
  archivedKey: string | null;
  lastFailureStage: Exclude<DurableStage, "requests"> | null;
  lastError: string | null;
  updatedAt: string;
};

export async function readEventState(redis: RedisLike, fingerprint: string) {
  const raw = await redis.get(buildEventStateKey(fingerprint));

  if (!raw) {
    return null;
  }

  return JSON.parse(raw) as EventState;
}

export async function writeEventState(
  redis: RedisLike,
  state: EventState,
) {
  await redis.set(
    buildEventStateKey(state.fingerprint),
    JSON.stringify(state),
    "EX",
    EVENT_STATE_TTL_SECONDS,
  );
}

export function buildInitialEventState(options: {
  provider: WebhookProvider;
  fingerprint: string;
  status: DurableStage;
  queueDelivered: boolean;
  archived: boolean;
  location: StoredLocation | null;
  archivedKey?: string | null;
  lastFailureStage?: Exclude<DurableStage, "requests"> | null;
  lastError?: string | null;
  nextAttemptAt?: string | null;
  now?: Date;
}) {
  const now = options.now ?? new Date();

  return {
    provider: options.provider,
    fingerprint: options.fingerprint,
    status: options.status,
    queueDelivered: options.queueDelivered,
    archived: options.archived,
    attempts: 0,
    nextAttemptAt: options.nextAttemptAt ?? now.toISOString(),
    location: options.location,
    archivedKey: options.archivedKey ?? null,
    lastFailureStage: options.lastFailureStage ?? null,
    lastError: options.lastError ?? null,
    updatedAt: now.toISOString(),
  } satisfies EventState;
}

export function isDueForRecovery(state: EventState | null, now: Date) {
  if (!state) {
    return true;
  }

  if (state.archived || state.status === "exhausted" || !state.nextAttemptAt) {
    return false;
  }

  return new Date(state.nextAttemptAt).getTime() <= now.getTime();
}

export function getNextRetryDelayMs(attemptsCompleted: number) {
  if (attemptsCompleted >= 20) {
    return null;
  }

  switch (attemptsCompleted) {
    case 1:
      return 30_000;
    case 2:
      return 2 * 60_000;
    case 3:
      return 5 * 60_000;
    case 4:
      return 15 * 60_000;
    case 5:
      return 30 * 60_000;
    case 6:
      return 60 * 60_000;
    default:
      return SIX_HOURS_MS;
  }
}

export function buildEventStateKey(fingerprint: string) {
  return `webhook-event:${fingerprint}`;
}
