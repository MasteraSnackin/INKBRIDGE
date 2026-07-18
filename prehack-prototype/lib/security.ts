import path from "node:path";

const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

export function assertJobId(value: string): string {
  if (!JOB_ID_PATTERN.test(value)) {
    throw new Error("Invalid job identifier");
  }
  return value;
}

export function cleanOriginalName(value: string): string {
  const base = path.basename(value).replace(/[\u0000-\u001f\u007f]/g, "");
  return base.slice(0, 180) || "upload";
}

export function isLoopbackRequest(request: Request): boolean {
  const urlHost = new URL(request.url).hostname.toLowerCase();
  const hostHeader = request.headers.get("host");
  if (!hostHeader) return false;
  try {
    const headerHost = new URL(`http://${hostHeader}`).hostname.toLowerCase();
    const forwardedHost = request.headers.get("x-forwarded-host");
    const forwardedHosts = forwardedHost
      ? forwardedHost.split(",").map((value) => value.trim()).filter(Boolean)
      : [];
    const forwardedAreLoopback = forwardedHosts.every((value) => {
      const hostname = new URL(`http://${value}`).hostname.toLowerCase();
      return LOOPBACK_HOSTS.has(hostname);
    });
    return (
      LOOPBACK_HOSTS.has(urlHost) &&
      LOOPBACK_HOSTS.has(headerHost) &&
      forwardedAreLoopback
    );
  } catch {
    return false;
  }
}

export function sameOrigin(request: Request): boolean {
  if (!isLoopbackRequest(request)) return false;
  if (request.headers.get("x-inkbridge-prototype") !== "local-ui") return false;
  const origin = request.headers.get("origin");
  if (!origin || origin === new URL(request.url).origin) return true;

  // The Codex in-app browser can proxy localhost with a different Origin value.
  // The non-simple local UI header forces a cross-site browser to preflight;
  // these routes intentionally do not grant CORS access.
  return true;
}

export function safeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return "Record not found";
    if (code === "EACCES" || code === "EPERM") return "Local file access was denied";
    return error.message.replaceAll(process.cwd(), "[prototype workspace]");
  }
  if (typeof error === "string" && error.trim()) return error;
  return "Unexpected error";
}
