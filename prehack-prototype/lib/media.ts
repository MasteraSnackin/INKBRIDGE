import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { open, readFile, rename, rm, stat } from "node:fs/promises";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { FFPROBE_PATH } from "@/lib/config";
import { sha256File } from "@/lib/hashing";
import type { StoredMedia } from "@/lib/types";

interface ProbeOutput {
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
  }>;
  format?: { duration?: string };
}

export interface VideoProbe {
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
}

const restrictedIpv4Networks = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  restrictedIpv4Networks.addSubnet(network, prefix, "ipv4");
}

const restrictedIpv6Networks = new BlockList();
for (const [network, prefix] of [
  ["::", 96],
  ["::ffff:0:0", 96],
  ["100::", 64],
  ["2001:10::", 28],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
] as const) {
  restrictedIpv6Networks.addSubnet(network, prefix, "ipv6");
}

function parseRate(value: string | undefined): number {
  if (!value) return 0;
  const parts = value.split("/");
  const numerator = Number(parts[0]);
  const denominator = Number(parts[1] ?? "1");
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return 0;
  }
  return numerator / denominator;
}

export async function probeVideo(filePath: string): Promise<VideoProbe> {
  const output = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      FFPROBE_PATH,
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:stream=codec_type,width,height,r_frame_rate",
        "-of",
        "json",
        filePath,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );

    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(stderr.trim() || `ffprobe exited with code ${code}`));
    });
  });

  const parsed = JSON.parse(output) as ProbeOutput;
  const video = parsed.streams?.find((stream) => stream.codec_type === "video");
  const duration = Number(parsed.format?.duration);
  const width = Number(video?.width);
  const height = Number(video?.height);
  const fps = parseRate(video?.r_frame_rate);

  if (![duration, width, height, fps].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error("The upload is not a readable video");
  }

  return {
    duration,
    width,
    height,
    fps,
    hasAudio: Boolean(parsed.streams?.some((stream) => stream.codec_type === "audio")),
  };
}

export async function looksLikeMp4OrMov(filePath: string): Promise<boolean> {
  const bytes = await readFile(filePath);
  if (bytes.length < 12) return false;
  return bytes.subarray(4, 8).toString("ascii") === "ftyp";
}

export function looksLikeImage(buffer: Buffer): boolean {
  const png = buffer.length >= 8 && buffer.subarray(0, 8).equals(
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  const jpeg = buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  const webp =
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP";
  return png || jpeg || webp;
}

export function imageExtension(mimeType: string): string {
  if (mimeType === "image/png") return "png";
  if (mimeType === "image/webp") return "webp";
  return "jpg";
}

export async function storedVideo(
  filePath: string,
  fileName: string,
  originalName: string,
  mimeType = "video/mp4",
): Promise<StoredMedia> {
  const [metadata, digest, fileStats] = await Promise.all([
    probeVideo(filePath),
    sha256File(filePath),
    stat(filePath),
  ]);
  return {
    fileName,
    originalName,
    mimeType,
    size: fileStats.size,
    sha256: digest,
    ...metadata,
  };
}

async function writeAll(
  handle: Awaited<ReturnType<typeof open>>,
  value: Uint8Array,
): Promise<void> {
  let offset = 0;
  while (offset < value.byteLength) {
    const { bytesWritten } = await handle.write(
      value,
      offset,
      value.byteLength - offset,
      null,
    );
    if (bytesWritten <= 0) throw new Error("Generated video could not be written locally");
    offset += bytesWritten;
  }
}

export function isPrivateNetworkAddress(address: string): boolean {
  const value = address.toLowerCase().split("%")[0].replace(/^\[|\]$/g, "");
  const family = isIP(value);
  if (family === 4) return restrictedIpv4Networks.check(value, "ipv4");
  if (family === 6) return restrictedIpv6Networks.check(value, "ipv6");
  return true;
}

interface ValidatedRemoteMediaTarget {
  url: URL;
  address: string;
  family: 4 | 6;
}

async function validatedRemoteMediaTarget(value: string | URL): Promise<ValidatedRemoteMediaTarget> {
  const url = value instanceof URL ? value : new URL(value);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("Generated video URL is not an authorised HTTPS resource");
  }
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    throw new Error("Generated video URL resolves to a local resource");
  }
  if (isIP(hostname)) {
    if (isPrivateNetworkAddress(hostname)) {
      throw new Error("Generated video URL resolves to a private network");
    }
    return { url, address: hostname, family: isIP(hostname) as 4 | 6 };
  }
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (
    addresses.length === 0 ||
    addresses.some(({ address }) => isPrivateNetworkAddress(address))
  ) {
    throw new Error("Generated video URL resolves to a private network");
  }
  const selected = addresses[0];
  if (selected.family !== 4 && selected.family !== 6) {
    throw new Error("Generated video URL resolved to an unsupported address");
  }
  return { url, address: selected.address, family: selected.family };
}

export function createPinnedLookup(address: string, family: 4 | 6): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

function requestPinnedRemoteMedia(
  target: ValidatedRemoteMediaTarget,
  signal: AbortSignal,
) {
  return new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const options: RequestOptions = {
      signal,
      servername: isIP(target.url.hostname.replace(/^\[|\]$/g, ""))
        ? undefined
        : target.url.hostname,
      lookup: createPinnedLookup(target.address, target.family),
    };
    const request = httpsRequest(target.url, options, resolve);
    request.on("error", reject);
    request.end();
  });
}

async function fetchRemoteMedia(url: string, signal: AbortSignal) {
  let current = await validatedRemoteMediaTarget(url);
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    const response = await requestPinnedRemoteMedia(current, signal);
    const status = response.statusCode ?? 0;
    if (![301, 302, 303, 307, 308].includes(status)) return response;
    const location = Array.isArray(response.headers.location)
      ? response.headers.location[0]
      : response.headers.location;
    response.destroy();
    if (!location || redirects === 5) {
      throw new Error("Generated video redirected too many times");
    }
    current = await validatedRemoteMediaTarget(new URL(location, current.url));
  }
  throw new Error("Generated video redirected too many times");
}

export async function downloadMedia(
  url: string,
  outputPath: string,
  maximumBytes = 200 * 1024 * 1024,
  timeoutMs = 90_000,
): Promise<void> {
  if (!Number.isFinite(maximumBytes) || maximumBytes <= 0) {
    throw new Error("Generated video byte limit is invalid");
  }
  const temporaryPath = `${outputPath}.${randomUUID()}.download`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const response = await fetchRemoteMedia(url, controller.signal);
    const status = response.statusCode ?? 0;
    if (status < 200 || status >= 300) {
      response.destroy();
      throw new Error(`Unable to retain generated video (${status})`);
    }
    const rawLength = Array.isArray(response.headers["content-length"])
      ? response.headers["content-length"][0]
      : response.headers["content-length"];
    const declaredSize = Number(rawLength ?? 0);
    if (Number.isFinite(declaredSize) && declaredSize > maximumBytes) {
      throw new Error("Generated video exceeds the prototype limit");
    }
    handle = await open(temporaryPath, "wx", 0o600);
    let received = 0;
    for await (const chunk of response) {
      const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      received += value.byteLength;
      if (received > maximumBytes) {
        controller.abort();
        response.destroy();
        throw new Error("Generated video exceeds the prototype limit");
      }
      await writeAll(handle, value);
    }
    await handle.sync();
    await handle.close();
    handle = undefined;
    await rename(temporaryPath, outputPath);
  } catch (error) {
    await handle?.close().catch(() => undefined);
    await rm(temporaryPath, { force: true }).catch(() => undefined);
    if (controller.signal.aborted && (error as Error).message !== "Generated video exceeds the prototype limit") {
      throw new Error("Generated video download timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
