import {
  clearFalCredential,
  getFalCredentialStatus,
  hasActiveFalCredentialOperations,
  setFalCredential,
} from "@/lib/fal-credentials";
import {
  falKeyRemovalIsLocked,
  falKeyReplacementIsLocked,
} from "@/lib/fal-key-policy";
import { hasActiveFalJobs } from "@/lib/job-store";
import { safeError, sameOrigin } from "@/lib/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_024;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const RESPONSE_HEADERS = {
  "Cache-Control": "no-store, max-age=0",
  Pragma: "no-cache",
};

class RequestTooLargeError extends Error {}

function response(payload: Record<string, unknown>, status = 200): Response {
  return Response.json(payload, { status, headers: RESPONSE_HEADERS });
}

function authorisedLocalRequest(request: Request): boolean {
  return (
    LOOPBACK_HOSTS.has(new URL(request.url).hostname) &&
    request.headers.get("x-inkbridge-prototype") === "local-ui" &&
    sameOrigin(request)
  );
}

async function readBoundedBody(request: Request): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let text = "";
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) return text + decoder.decode();
    bytesRead += chunk.value.byteLength;
    if (bytesRead > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new RequestTooLargeError();
    }
    text += decoder.decode(chunk.value, { stream: true });
  }
}

async function keyReplacementIsLocked(): Promise<boolean> {
  const activeCredentialOperation = hasActiveFalCredentialOperations();
  if (activeCredentialOperation) return true;
  const [activeFalJob, credential] = await Promise.all([
    hasActiveFalJobs(),
    getFalCredentialStatus(),
  ]);
  return falKeyReplacementIsLocked(activeCredentialOperation, activeFalJob, credential);
}

async function keyRemovalIsLocked(): Promise<boolean> {
  return falKeyRemovalIsLocked(
    hasActiveFalCredentialOperations(),
    await hasActiveFalJobs(),
  );
}

function publicStatus(status: Awaited<ReturnType<typeof getFalCredentialStatus>>) {
  return {
    falConfigured: status.configured,
    falKeySource: status.source,
    falKeyVerification: status.verification,
    falKeyLocked: false,
    falKeyRemovalLocked: false,
  };
}

export async function POST(request: Request) {
  if (!authorisedLocalRequest(request)) return response({ error: "Local UI request rejected" }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return response({ error: "Content-Type must be application/json" }, 415);
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    return response({ error: "Key settings request is too large" }, 413);
  }
  if (await keyReplacementIsLocked()) {
    return response({ error: "Wait for the active fal job before changing the key" }, 409);
  }

  try {
    const raw = await readBoundedBody(request);
    let input: { key?: unknown; persistence?: unknown };
    try {
      input = JSON.parse(raw) as { key?: unknown; persistence?: unknown };
    } catch {
      return response({ error: "Malformed JSON body" }, 400);
    }
    if (input.persistence !== "session" && input.persistence !== "local-file") {
      return response({ error: "Choose session-only or .env.local storage" }, 400);
    }
    const status = await setFalCredential(input.key, input.persistence);
    return response(publicStatus(status));
  } catch (error) {
    if (error instanceof RequestTooLargeError) {
      return response({ error: "Key settings request is too large" }, 413);
    }
    return response({ error: safeError(error) }, 400);
  }
}

export async function DELETE(request: Request) {
  if (!authorisedLocalRequest(request)) return response({ error: "Local UI request rejected" }, 403);
  if (await keyRemovalIsLocked()) {
    return response({ error: "Wait for the active fal job before removing the key" }, 409);
  }

  try {
    const current = await getFalCredentialStatus();
    if (current.source === "environment") {
      return response(
        { error: "This key comes from the server environment and must be removed there" },
        409,
      );
    }
    const status = await clearFalCredential();
    return response(publicStatus(status));
  } catch (error) {
    return response({ error: safeError(error) }, 400);
  }
}
