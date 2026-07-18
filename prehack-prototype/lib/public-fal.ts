import type { FalRecord, PublicFalRecord } from "@/lib/types";

export function sanitisePublicText(value: string): string {
  return value
    .replace(/https?:\/\/\S+/gi, "[remote resource]")
    .replace(/\bFAL_KEY\s*=\s*\S+/gi, "FAL_KEY=[redacted]")
    .replace(/\b[A-Za-z0-9._+/=-]{8,}:[A-Za-z0-9._+/=-]{8,}\b/g, "[credential redacted]")
    .slice(0, 300);
}

function sanitisePublicValue(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[nested value omitted]";
  if (typeof value === "string") return sanitisePublicText(value);
  if (Array.isArray(value)) {
    return value.slice(0, 100).map((entry) => sanitisePublicValue(entry, depth + 1));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !/(?:url|key|secret|token|credential)/i.test(key))
        .map(([key, entry]) => [key, sanitisePublicValue(entry, depth + 1)]),
    );
  }
  return value;
}

export function sanitiseFalRecord(record: FalRecord): PublicFalRecord {
  const referenceImageProvided = Boolean(record.input.reference_image_url);
  const safeInput = Object.fromEntries(
    Object.entries(record.input)
      .filter(([key]) => !/(?:url|key|secret|token|credential)/i.test(key))
      .map(([key, value]) => [key, sanitisePublicValue(value)]),
  );
  const safeStatusHistory = record.statusHistory.slice(-100).map((event) => ({
    checkedAt: event.checkedAt,
    status: String(event.status).slice(0, 40),
    queuePosition:
      typeof event.queuePosition === "number" ? event.queuePosition : undefined,
  }));
  const safePollError = [
    "authentication",
    "temporary status error",
    "cancellation error",
  ].includes(record.lastPollError ?? "")
    ? record.lastPollError
    : undefined;

  return {
    endpoint: record.endpoint,
    requestId: record.requestId,
    submittedAt: record.submittedAt,
    input: {
      ...safeInput,
      reference_image_provided: referenceImageProvided,
    },
    queueStatus: record.queueStatus,
    logCount: record.logs.length,
    statusHistory: safeStatusHistory,
    seed: record.seed,
    actualPrompt:
      typeof record.actualPrompt === "string"
        ? sanitisePublicText(record.actualPrompt)
        : record.actualPrompt,
    estimatedCostUsd: record.estimatedCostUsd,
    pricePerSecondUsd: record.pricePerSecondUsd,
    pollFailures: record.pollFailures,
    lastPollError: safePollError,
    lastCheckedAt: record.lastCheckedAt,
    completedAt: record.completedAt,
    cancelledAt: record.cancelledAt,
  };
}
