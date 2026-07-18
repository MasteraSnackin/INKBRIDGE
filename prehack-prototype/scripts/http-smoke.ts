import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PublicJob, TransitionSpec } from "../lib/types.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");
const dataRoot = await mkdtemp(path.join(tmpdir(), "inkbridge-http-smoke-"));
let serverOutput = "";

async function availablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Unable to allocate a local test port"));
        return;
      }
      const { port } = address;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

const port = await availablePort();
const baseUrl = `http://127.0.0.1:${port}`;
const server = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "--hostname", "127.0.0.1", "--port", String(port)],
  {
    cwd: projectRoot,
    env: { ...process.env, INKBRIDGE_DATA_ROOT: dataRoot },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

for (const stream of [server.stdout, server.stderr]) {
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    serverOutput = `${serverOutput}${chunk}`.slice(-12_000);
  });
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForServer(): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (server.exitCode !== null) {
      throw new Error(`Production server exited before becoming ready\n${serverOutput}`);
    }
    try {
      const response = await fetch(`${baseUrl}/api/config`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.status === 200) return;
    } catch {
      // The production server is still starting.
    }
    await delay(100);
  }
  throw new Error(`Production server did not become ready\n${serverOutput}`);
}

async function jsonRequest<T>(
  pathname: string,
  expectedStatus: number,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  if ((init.method ?? "GET").toUpperCase() !== "GET") {
    headers.set("X-Inkbridge-Prototype", "local-ui");
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers,
    signal: AbortSignal.timeout(60_000),
  });
  assert.equal(response.status, expectedStatus, `${init.method ?? "GET"} ${pathname}`);
  return await response.json() as T;
}

async function rawStatus(
  pathname: string,
  headers: Record<string, string>,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: "127.0.0.1",
      port,
      path: pathname,
      method: "GET",
      headers,
    }, (response) => {
      response.resume();
      response.once("end", () => resolve(response.statusCode ?? 0));
    });
    request.once("error", reject);
    request.end();
  });
}

async function stopServer(): Promise<void> {
  if (server.exitCode !== null) return;
  server.kill("SIGTERM");
  await Promise.race([
    new Promise<void>((resolve) => server.once("exit", () => resolve())),
    delay(5_000),
  ]);
  if (server.exitCode === null) server.kill("SIGKILL");
}

try {
  await waitForServer();

  const root = await fetch(baseUrl, { signal: AbortSignal.timeout(5_000) });
  assert.equal(root.status, 200);
  const config = await jsonRequest<{ prototype: boolean; submissionEligible: boolean }>(
    "/api/config",
    200,
  );
  assert.equal(config.prototype, true);
  assert.equal(config.submissionEligible, false);

  assert.equal(
    await rawStatus("/api/jobs", { Host: "rebound.invalid" }),
    403,
  );
  assert.equal(
    await rawStatus("/api/jobs", {
      Host: `127.0.0.1:${port}`,
      "X-Forwarded-Host": "rebound.invalid",
    }),
    403,
  );
  const missingMutationHeader = await fetch(`${baseUrl}/api/demo`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(missingMutationHeader.status, 403);

  const invalidKey = await jsonRequest<{ error: string }>("/api/config/fal-key", 400, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key: "invalid-key", persistence: "session" }),
  });
  assert.equal(invalidKey.error, "Enter the key_id:key_secret value supplied by fal");

  const demo = await jsonRequest<{ job: PublicJob }>("/api/demo", 201, { method: "POST" });
  assert.equal(demo.job.status, "styled");
  assert.ok(demo.job.styled);

  const duplicate = await jsonRequest<{ job: PublicJob }>(
    `/api/jobs/${demo.job.id}/duplicate`,
    201,
    { method: "POST" },
  );
  assert.notEqual(duplicate.job.id, demo.job.id);
  assert.equal(duplicate.job.status, "uploaded");
  assert.equal(duplicate.job.styled, undefined);
  assert.equal(duplicate.job.source.sha256, demo.job.source.sha256);

  const sourceRange = await fetch(`${baseUrl}${demo.job.source.url}`, {
    headers: { Range: "bytes=0-31" },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(sourceRange.status, 206);
  assert.match(sourceRange.headers.get("content-range") ?? "", /^bytes 0-31\//);

  const invalidTransition = {
    ...demo.job.transition,
    startSeconds: 3,
    endSeconds: 2,
  };
  const invalidRender = await jsonRequest<{ error: string }>(`/api/jobs/${demo.job.id}/render`, 400, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(invalidTransition),
  });
  assert.match(invalidRender.error, /fit within the output frame range/);
  const afterInvalid = await jsonRequest<{ job: PublicJob }>(`/api/jobs/${demo.job.id}`, 200);
  assert.equal(afterInvalid.job.render, undefined);
  assert.equal(afterInvalid.job.status, "styled");

  const brush = await jsonRequest<{ job: PublicJob }>(`/api/jobs/${demo.job.id}/render`, 200, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(demo.job.transition),
  });
  assert.equal(brush.job.status, "complete");
  assert.ok(brush.job.render);

  const panelTransition: TransitionSpec = {
    ...demo.job.transition,
    effect: "panel-break",
    panelHoldFrames: 10,
  };
  const panel = await jsonRequest<{ job: PublicJob }>(`/api/jobs/${demo.job.id}/render`, 200, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(panelTransition),
  });
  assert.equal(panel.job.status, "complete");
  assert.ok(panel.job.render);
  assert.notEqual(panel.job.render.sha256, brush.job.render.sha256);

  const renderRange = await fetch(`${baseUrl}${panel.job.render.url}`, {
    headers: { Range: "bytes=-64" },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(renderRange.status, 206);
  const provenance = await jsonRequest<{ notice: string; artifacts: { render: unknown } }>(
    panel.job.provenanceUrl,
    200,
  );
  assert.match(provenance.notice, /pre-hack prototype/i);
  assert.ok(provenance.artifacts.render);

  await jsonRequest<{ deleted: true }>(`/api/jobs/${duplicate.job.id}`, 200, { method: "DELETE" });
  await jsonRequest<{ deleted: true }>(`/api/jobs/${demo.job.id}`, 200, { method: "DELETE" });

  process.stdout.write(
    "HTTP smoke passed: production UI, security guards, duplication, both renders, media ranges and provenance.\n",
  );
} catch (error) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  process.stderr.write(`${message}\n${serverOutput}`);
  process.exitCode = 1;
} finally {
  await stopServer();
  await rm(dataRoot, { recursive: true, force: true });
}
