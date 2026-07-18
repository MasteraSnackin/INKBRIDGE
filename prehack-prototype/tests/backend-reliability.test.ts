import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { LookupOptions } from "node:dns";
import { mkdir, stat, utimes } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import type { JobRecord } from "../lib/types.ts";

const projectRoot = path.resolve(import.meta.dirname, "..");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,export default undefined", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const target = path.join(projectRoot, `${specifier.slice(2)}.ts`);
      return { url: pathToFileURL(target).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const {
  deleteJob,
  ensureJobDirectory,
  isActiveFalRequest,
  isStaleJobLock,
  isInterruptedSubmission,
  jobDirectory,
  listRecentJobs,
  MAX_FAL_POLL_FAILURES,
  recordFalPollFailure,
  readJob,
  STALE_JOB_LOCK_MS,
  STALE_SUBMISSION_MS,
  withJobLock,
  writeJob,
} = await import("../lib/job-store.ts");
const { sanitiseFalRecord } = await import("../lib/public-fal.ts");
const { createPinnedLookup, isPrivateNetworkAddress } = await import("../lib/media.ts");
const { isLoopbackRequest, sameOrigin } = await import("../lib/security.ts");
const {
  closeAfterTerminalFalStatusError,
  isTerminalFalResultError,
  isTerminalFalStatusError,
  markFalCancellationRequested,
} = await import("../lib/fal.ts");
const { ApiError } = await import("@fal-ai/client");

function exampleJob(id: string, updatedAt: string): JobRecord {
  const createdAt = "2026-07-15T10:00:00.000Z";
  return {
    schemaVersion: "inkbridge-prototype-job-v1",
    id,
    createdAt,
    updatedAt,
    status: "queued",
    mode: "fal",
    prompt: "Original automotive ink treatment",
    source: {
      fileName: "source.mp4",
      originalName: "source.mp4",
      mimeType: "video/mp4",
      size: 100,
      sha256: "a".repeat(64),
      duration: 4,
      width: 1280,
      height: 720,
      fps: 25,
      hasAudio: true,
    },
    transition: {
      effect: "brush-shift",
      direction: "action-to-ink",
      wipeDirection: "left-to-right",
      startSeconds: 1,
      endSeconds: 2,
      feather: 0.1,
      panelHoldFrames: 10,
    },
    fal: {
      endpoint: "fal-ai/wan/v2.7/edit-video",
      requestId: "request-test",
      submittedAt: createdAt,
      input: {
        prompt: "Original automotive ink treatment",
        video_url: "https://storage.example/private-source.mp4",
        reference_image_url: "https://storage.example/private-reference.png",
        api_key: "abcdefgh:supersecretvalue",
        options: {
          callback_url: "http://127.0.0.1/private",
          nested_secret: "must-not-leak",
          label: "safe nested value",
        },
      },
      queueStatus: "IN_QUEUE",
      logs: [{ message: "private log payload" }],
      statusHistory: [{
        checkedAt: createdAt,
        status: "IN_QUEUE",
        metrics: { private_url: "https://storage.example/private" },
      }],
      sourceFalUrl: "https://storage.example/private-source.mp4",
      referenceFalUrl: "https://storage.example/private-reference.png",
      pollFailures: 0,
    },
    events: [{ at: createdAt, stage: "queue", message: "fal request queued" }],
  };
}

test("fresh operation locks remain intact while stale locks are recovered", async () => {
  assert.equal(isStaleJobLock(Date.now() - STALE_JOB_LOCK_MS + 1), false);
  assert.equal(isStaleJobLock(Date.now() - STALE_JOB_LOCK_MS - 1), true);

  const freshId = randomUUID();
  const staleId = randomUUID();
  try {
    await ensureJobDirectory(freshId);
    const freshLock = path.join(jobDirectory(freshId), ".operation-lock");
    await mkdir(freshLock, { mode: 0o700 });
    await assert.rejects(() => withJobLock(freshId, async () => undefined), {
      name: "JobBusyError",
    });
    assert.equal((await stat(freshLock)).isDirectory(), true);

    await ensureJobDirectory(staleId);
    const staleLock = path.join(jobDirectory(staleId), ".operation-lock");
    await mkdir(staleLock, { mode: 0o700 });
    const old = new Date(Date.now() - STALE_JOB_LOCK_MS - 60_000);
    await utimes(staleLock, old, old);
    let ran = false;
    await withJobLock(staleId, async () => {
      ran = true;
    });
    assert.equal(ran, true);
    await assert.rejects(() => stat(staleLock), { code: "ENOENT" });
  } finally {
    await Promise.all([deleteJob(freshId), deleteJob(staleId)]);
  }
});

test("an interrupted submission becomes recoverable only with duplicate-spend confirmation", async () => {
  const job = exampleJob(randomUUID(), "2026-07-15T10:00:00.000Z");
  job.status = "submitting";
  job.fal = undefined;
  const updatedAtMs = Date.parse(job.updatedAt);
  assert.equal(
    isInterruptedSubmission(job, updatedAtMs + STALE_SUBMISSION_MS - 1),
    false,
  );
  assert.equal(
    isInterruptedSubmission(job, updatedAtMs + STALE_SUBMISSION_MS),
    true,
  );
  try {
    await writeJob(job);
    const recovered = await readJob(job.id);
    assert.equal(recovered.status, "failed");
    assert.equal(recovered.submissionOutcomeUnknown, true);
    assert.match(recovered.error ?? "", /check the fal dashboard/i);
  } finally {
    await deleteJob(job.id);
  }
});

test("recent jobs are newest first and the result count is bounded", async () => {
  const olderId = randomUUID();
  const newerId = randomUUID();
  try {
    await writeJob(exampleJob(olderId, "2099-01-01T00:00:00.000Z"));
    await writeJob(exampleJob(newerId, "2099-01-02T00:00:00.000Z"));
    const recent = await listRecentJobs(30);
    const testIds = recent.map((job) => job.id).filter((id) => id === olderId || id === newerId);
    assert.deepEqual(testIds, [newerId, olderId]);
    assert.ok((await listRecentJobs(999)).length <= 30);
  } finally {
    await Promise.all([deleteJob(olderId), deleteJob(newerId)]);
  }
});

test("repeated polling failures pause without orphaning the paid request", () => {
  let job = exampleJob(randomUUID(), "2026-07-15T10:00:00.000Z");
  for (let failure = 1; failure <= MAX_FAL_POLL_FAILURES; failure += 1) {
    job = recordFalPollFailure(job, `2026-07-15T10:00:0${failure}.000Z`);
    assert.equal(job.fal?.pollFailures, failure);
    assert.equal(job.status, "queued");
  }
  assert.match(job.error ?? "", /Automatic fal status checks are paused/);
  assert.equal(isActiveFalRequest(job), true);
});

test("an explicit fal completion error is terminal rather than an active retained request", () => {
  const job = exampleJob(randomUUID(), new Date().toISOString());
  job.status = "failed";
  job.fal!.queueStatus = "ERROR";
  job.error = "fal generation failed";
  assert.equal(isActiveFalRequest(job), false);
});

test("terminal fal result errors stop polling while transient provider errors remain retryable", () => {
  assert.equal(
    isTerminalFalResultError(new ApiError({ message: "not found", status: 404 })),
    true,
  );
  assert.equal(
    isTerminalFalResultError(new ApiError({ message: "unavailable", status: 503 })),
    false,
  );
  assert.equal(
    isTerminalFalStatusError(new ApiError({ message: "not found", status: 404 })),
    true,
  );
  assert.equal(
    isTerminalFalStatusError(new ApiError({ message: "unavailable", status: 503 })),
    false,
  );
});

test("cancellation remains active until fal status resolves", () => {
  const requestedAt = "2026-07-15T10:05:00.000Z";
  const queued = exampleJob(randomUUID(), "2026-07-15T10:00:00.000Z");
  const cancelling = markFalCancellationRequested(queued, requestedAt);
  assert.equal(cancelling.status, "cancelling");
  assert.equal(cancelling.fal?.queueStatus, "CANCELLATION_REQUESTED");
  assert.equal(cancelling.fal?.cancellationRequestedAt, requestedAt);
  assert.equal(isActiveFalRequest(cancelling), true);

  const closed = closeAfterTerminalFalStatusError(
    cancelling,
    404,
    "2026-07-15T10:05:05.000Z",
  );
  assert.equal(closed.status, "cancelled");
  assert.equal(closed.fal?.queueStatus, "CANCELLED");
  assert.equal(isActiveFalRequest(closed), false);

  const missing = closeAfterTerminalFalStatusError(
    queued,
    404,
    "2026-07-15T10:05:05.000Z",
  );
  assert.equal(missing.status, "failed");
  assert.equal(missing.fal?.queueStatus, "ERROR");
  assert.match(missing.error ?? "", /HTTP 404/);
  assert.equal(isActiveFalRequest(missing), false);
});

test("public fal proof excludes storage URLs, logs, metrics and credentials", () => {
  const fal = exampleJob(randomUUID(), "2026-07-15T10:00:00.000Z").fal!;
  const serialised = JSON.stringify(sanitiseFalRecord(fal));
  assert.doesNotMatch(serialised, /storage\.example/);
  assert.doesNotMatch(serialised, /private log payload/);
  assert.doesNotMatch(serialised, /supersecretvalue/);
  assert.doesNotMatch(serialised, /private_url/);
  assert.doesNotMatch(serialised, /must-not-leak|callback_url|127\.0\.0\.1/);
  assert.match(serialised, /safe nested value/);
  assert.match(serialised, /request-test/);
  assert.match(serialised, /reference_image_provided/);
});

test("generated-media downloads reject loopback and private network addresses", () => {
  for (const address of [
    "127.0.0.1",
    "10.0.0.5",
    "172.16.2.4",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "[::1]",
    "::7f00:1",
    "fd00::1",
    "fe80::1",
    "fec0::1",
    "::ffff:127.0.0.1",
  ]) {
    assert.equal(isPrivateNetworkAddress(address), true, address);
  }
  assert.equal(isPrivateNetworkAddress("8.8.8.8"), false);
  assert.equal(isPrivateNetworkAddress("2606:4700:4700::1111"), false);
});

test("pinned DNS lookup supports Node's single-address and all-address callback shapes", async () => {
  const pinned = createPinnedLookup("8.8.8.8", 4);
  await new Promise<void>((resolve, reject) => {
    pinned("media.example", { all: true } as LookupOptions, (error, address) => {
      if (error) return reject(error);
      assert.deepEqual(address, [{ address: "8.8.8.8", family: 4 }]);
      resolve();
    });
  });
  await new Promise<void>((resolve, reject) => {
    pinned("media.example", { all: false } as LookupOptions, (error, address, family) => {
      if (error) return reject(error);
      assert.equal(address, "8.8.8.8");
      assert.equal(family, 4);
      resolve();
    });
  });
});

test("local API mutations reject rebound hosts and missing UI headers", () => {
  const local = new Request("http://127.0.0.1:4317/api/demo", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:4317",
      Origin: "http://127.0.0.1:4317",
      "X-Inkbridge-Prototype": "local-ui",
    },
  });
  const missingHeader = new Request("http://127.0.0.1:4317/api/demo", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:4317",
      Origin: "http://127.0.0.1:4317",
    },
  });
  const rebound = new Request("http://rebound.invalid:4317/api/demo", {
    method: "POST",
    headers: {
      Host: "rebound.invalid:4317",
      Origin: "http://rebound.invalid:4317",
      "X-Inkbridge-Prototype": "local-ui",
    },
  });
  const forgedHost = new Request("http://127.0.0.1:4317/api/demo", {
    method: "POST",
    headers: {
      Host: "rebound.invalid:4317",
      Origin: "http://127.0.0.1:4317",
      "X-Inkbridge-Prototype": "local-ui",
    },
  });
  const forgedForwardedHost = new Request("http://127.0.0.1:4317/api/demo", {
    method: "POST",
    headers: {
      Host: "127.0.0.1:4317",
      "X-Forwarded-Host": "rebound.invalid",
      Origin: "http://127.0.0.1:4317",
      "X-Inkbridge-Prototype": "local-ui",
    },
  });
  assert.equal(isLoopbackRequest(local), true);
  assert.equal(sameOrigin(local), true);
  assert.equal(sameOrigin(missingHeader), false);
  assert.equal(isLoopbackRequest(rebound), false);
  assert.equal(sameOrigin(rebound), false);
  assert.equal(isLoopbackRequest(forgedHost), false);
  assert.equal(sameOrigin(forgedHost), false);
  assert.equal(isLoopbackRequest(forgedForwardedHost), false);
  assert.equal(sameOrigin(forgedForwardedHost), false);
});
