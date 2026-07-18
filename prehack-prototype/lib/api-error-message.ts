interface StructuredApiError {
  message?: unknown;
}

export function apiErrorMessage(payload: unknown, status: number): string {
  if (!payload || typeof payload !== "object") return `Local request failed (${status})`;
  const error = (payload as { error?: unknown }).error;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const message = (error as StructuredApiError).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return `Local request failed (${status})`;
}
