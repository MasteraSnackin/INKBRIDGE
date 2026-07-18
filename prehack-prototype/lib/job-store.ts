import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_ROOT } from "@/lib/config";
import { finalFrameSeconds, snapSecondsToFrame } from "@/lib/render-spec";
import { sanitiseFalRecord, sanitisePublicText } from "@/lib/public-fal";
import { assertJobId } from "@/lib/security";
import type { JobEvent, JobRecord, PublicJob, StoredMedia } from "@/lib/types";

export const STALE_JOB_LOCK_MS = 30 * 60 * 1000;
export const STALE_SUBMISSION_MS = 10 * 60 * 1000;
export const MAX_FAL_POLL_FAILURES = 4;
const JOB_LOCK_HEARTBEAT_MS = 60 * 1000;
const MAX_PUBLIC_EVENTS = 100;
const DEFAULT_RECENT_JOB_LIMIT = 12;
const MAX_RECENT_JOB_LIMIT = 30;

export function jobsRoot(): string {
  return path.join(DATA_ROOT, "jobs");
}

export function jobDirectory(id: string): string {
  return path.join(jobsRoot(), assertJobId(id));
}

export function jobFile(id: string, fileName: string): string {
  if (!/^[a-z0-9][a-z0-9._-]{0,80}$/i.test(fileName)) {
    throw new Error("Invalid stored filename");
  }
  return path.join(jobDirectory(id), fileName);
}

export class JobBusyError extends Error {
  constructor() {
    super("This shot is already being modified");
    this.name = "JobBusyError";
  }
}

export class JobStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JobStateError";
  }
}

export async function ensureJobDirectory(id: string): Promise<string> {
  const directory = jobDirectory(id);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return directory;
}

export async function deleteJob(id: string): Promise<void> {
  await rm(jobDirectory(id), { recursive: true, force: true });
}

export async function hasActiveFalJobs(): Promise<boolean> {
  let entries;
  try {
    entries = await readdir(jobsRoot(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    try {
      const job = await readJob(entry.name);
      if (isActiveFalRequest(job)) return true;
    } catch {
      // Ignore incomplete or non-job directories such as operation locks.
    }
  }
  return false;
}

export function isActiveFalRequest(
  job: Pick<JobRecord, "status" | "mode" | "fal" | "styled">,
): boolean {
  if (job.mode !== "fal") return false;
  if (["submitting", "queued", "in_progress", "cancelling"].includes(job.status)) {
    return true;
  }
  if (!job.fal || job.styled) return false;
  return ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"].includes(job.fal.queueStatus);
}

export function isStaleJobLock(mtimeMs: number, nowMs = Date.now()): boolean {
  return Number.isFinite(mtimeMs) && nowMs - mtimeMs >= STALE_JOB_LOCK_MS;
}

export function isInterruptedSubmission(
  job: Pick<JobRecord, "status" | "fal" | "updatedAt">,
  nowMs = Date.now(),
): boolean {
  const updatedAt = Date.parse(job.updatedAt);
  return (
    job.status === "submitting" &&
    !job.fal &&
    Number.isFinite(updatedAt) &&
    nowMs - updatedAt >= STALE_SUBMISSION_MS
  );
}

interface JobLockLease {
  directory: string;
  token: string;
}

async function acquireJobLock(id: string): Promise<JobLockLease> {
  await ensureJobDirectory(id);
  const lockDirectory = path.join(jobDirectory(id), ".operation-lock");

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await mkdir(lockDirectory, { mode: 0o700 });
      const token = randomUUID();
      try {
        await writeFile(
          path.join(lockDirectory, "owner.json"),
          JSON.stringify({ acquiredAt: new Date().toISOString(), pid: process.pid, token }),
          { encoding: "utf8", mode: 0o600 },
        );
      } catch (error) {
        await rm(lockDirectory, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
      return { directory: lockDirectory, token };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;

      let lockStats;
      try {
        lockStats = await stat(lockDirectory);
      } catch (statError) {
        if ((statError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw statError;
      }
      if (!isStaleJobLock(lockStats.mtimeMs)) throw new JobBusyError();

      const staleDirectory = path.join(
        jobDirectory(id),
        `.operation-lock.stale.${randomUUID()}`,
      );
      try {
        await rename(lockDirectory, staleDirectory);
        await rm(staleDirectory, { recursive: true, force: true });
      } catch (renameError) {
        if ((renameError as NodeJS.ErrnoException).code === "ENOENT") continue;
        throw new JobBusyError();
      }
    }
  }
  throw new JobBusyError();
}

export async function withJobLock<T>(id: string, action: () => Promise<T>): Promise<T> {
  const lease = await acquireJobLock(id);
  const heartbeat = setInterval(() => {
    const now = new Date();
    void utimes(lease.directory, now, now).catch(() => undefined);
  }, JOB_LOCK_HEARTBEAT_MS);
  heartbeat.unref();
  try {
    return await action();
  } finally {
    clearInterval(heartbeat);
    try {
      const owner = JSON.parse(
        await readFile(path.join(lease.directory, "owner.json"), "utf8"),
      ) as { token?: unknown };
      if (owner.token === lease.token) {
        await rm(lease.directory, { recursive: true, force: true });
      }
    } catch {
      // The job or an already-stale lease may have been removed elsewhere.
    }
  }
}

export function appendJobEvent(
  job: JobRecord,
  stage: string,
  message: string,
  at = new Date().toISOString(),
): JobRecord {
  const event: JobEvent = { at, stage, message };
  const events = [...(job.events ?? []), event].slice(-MAX_PUBLIC_EVENTS);
  return { ...job, events };
}

export function recordFalPollFailure(
  job: JobRecord,
  at = new Date().toISOString(),
): JobRecord {
  if (!job.fal) return job;
  const failures = Math.min((job.fal.pollFailures ?? 0) + 1, MAX_FAL_POLL_FAILURES);
  const paused = failures >= MAX_FAL_POLL_FAILURES;
  const message = paused
    ? "fal status checks are paused; the retained request can be checked again manually"
    : `fal status check failed; retry ${failures} of ${MAX_FAL_POLL_FAILURES}`;
  return appendJobEvent({
    ...job,
    error: paused
      ? "Automatic fal status checks are paused; retry the retained request or cancel it"
      : undefined,
    fal: {
      ...job.fal,
      pollFailures: failures,
      lastPollError: "temporary status error",
      lastCheckedAt: at,
    },
  }, "queue", message, at);
}

function normaliseLegacyJob(job: JobRecord): JobRecord {
  const sourceDuration = job.source.duration;
  let startSeconds = Math.max(0, snapSecondsToFrame(job.transition.startSeconds));
  let endSeconds = snapSecondsToFrame(job.transition.endSeconds);
  if (sourceDuration) {
    const duration = job.styled?.duration
      ? Math.min(sourceDuration, job.styled.duration)
      : sourceDuration;
    const lastFrame = finalFrameSeconds(duration);
    endSeconds = Math.min(lastFrame, endSeconds);
    if (endSeconds - startSeconds < 0.2) {
      startSeconds = Math.max(0, snapSecondsToFrame(endSeconds - 0.2));
    }
    if (endSeconds - startSeconds < 0.2) {
      endSeconds = Math.min(lastFrame, snapSecondsToFrame(startSeconds + 0.2));
    }
  }

  const events = Array.isArray(job.events) && job.events.length > 0
    ? job.events.slice(-MAX_PUBLIC_EVENTS)
    : [{
        at: job.createdAt,
        stage: "record",
        message: "Earlier prototype record loaded",
      }];

  const normalised: JobRecord = {
    ...job,
    transition: {
      ...job.transition,
      effect: job.transition.effect ?? "brush-shift",
      panelHoldFrames: job.transition.panelHoldFrames ?? 10,
      startSeconds,
      endSeconds,
    },
    events,
    fal: job.fal
      ? {
          ...job.fal,
          logs: Array.isArray(job.fal.logs) ? job.fal.logs : [],
          statusHistory: Array.isArray(job.fal.statusHistory) ? job.fal.statusHistory : [],
          pollFailures: job.fal.pollFailures ?? 0,
        }
      : undefined,
  };

  if (!isInterruptedSubmission(normalised)) return normalised;
  const recoveredAt = new Date().toISOString();
  return {
    ...normalised,
    status: "failed",
    error: "fal submission outcome is unknown; check the fal dashboard before any retry",
    submissionOutcomeUnknown: true,
    events: [
      ...(normalised.events ?? []),
      {
        at: recoveredAt,
        stage: "submit",
        message: "Interrupted fal submission recovered with an unknown outcome; dashboard confirmation is required before retry",
      },
    ].slice(-MAX_PUBLIC_EVENTS),
  };
}

export async function readJob(id: string): Promise<JobRecord> {
  const raw = await readFile(jobFile(id, "job.json"), "utf8");
  return normaliseLegacyJob(JSON.parse(raw) as JobRecord);
}

export async function writeJob(job: JobRecord): Promise<void> {
  await ensureJobDirectory(job.id);
  const target = jobFile(job.id, "job.json");
  const temporary = jobFile(job.id, `job.${randomUUID()}.tmp`);
  await writeFile(temporary, JSON.stringify(job, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(temporary, target);
}

export async function updateJob(
  id: string,
  updater: (job: JobRecord) => JobRecord | Promise<JobRecord>,
): Promise<JobRecord> {
  const current = await readJob(id);
  const next = await updater(current);
  next.updatedAt = new Date().toISOString();
  await writeJob(next);
  return next;
}

export async function listRecentJobs(limit = DEFAULT_RECENT_JOB_LIMIT): Promise<JobRecord[]> {
  const boundedLimit = Math.max(1, Math.min(MAX_RECENT_JOB_LIMIT, Math.trunc(limit) || 1));
  let entries;
  try {
    entries = await readdir(jobsRoot(), { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }

  const candidates = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => readJob(entry.name).catch(() => undefined)),
  );
  return candidates
    .filter((job): job is JobRecord => Boolean(job))
    .sort((left, right) => {
      const rightTime = Date.parse(right.updatedAt || right.createdAt) || 0;
      const leftTime = Date.parse(left.updatedAt || left.createdAt) || 0;
      return rightTime - leftTime;
    })
    .slice(0, boundedLimit);
}

function publicMedia(id: string, media: StoredMedia): PublicJob["source"] {
  const { fileName, ...metadata } = media;
  return {
    ...metadata,
    url: `/api/media/${id}/${encodeURIComponent(fileName)}`,
  };
}

export function toPublicJob(job: JobRecord): PublicJob {
  const publicRecord = {
    ...job,
    prompt: sanitisePublicText(job.prompt),
    error: job.error ? sanitisePublicText(job.error) : undefined,
    events: job.events?.map((event) => ({
      ...event,
      stage: sanitisePublicText(event.stage),
      message: sanitisePublicText(event.message),
    })),
  };
  delete publicRecord.fal;
  return {
    ...publicRecord,
    fal: job.fal ? sanitiseFalRecord(job.fal) : undefined,
    source: publicMedia(job.id, job.source),
    reference: job.reference ? publicMedia(job.id, job.reference) : undefined,
    styled: job.styled ? publicMedia(job.id, job.styled) : undefined,
    render: job.render ? publicMedia(job.id, job.render) : undefined,
    provenanceUrl: `/api/jobs/${job.id}/provenance`,
  };
}
