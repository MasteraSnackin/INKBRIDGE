"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PublicJob, TransitionSpec } from "@/lib/types";
import {
  panelPreviewMediaTime,
  transitionClipPath,
  transitionMaskImage,
  transitionProgress,
} from "@/lib/transition";
import {
  finalFrameSeconds,
  frameForSeconds,
  OUTPUT_FPS,
  secondsForFrame,
  snapSecondsToFrame,
} from "@/lib/render-spec";
import { apiErrorMessage } from "@/lib/api-error-message";

const DEFAULT_PROMPT = `Preserve the exact camera movement, framing, vehicle trajectory and wheel motion. Transform the scene into original monochrome dry-brush automotive comic artwork: white paper, bold black brushwork, controlled cross-hatching and directional speed lines. Keep the same original white sports coupé. No logos, badges, lettering, additional vehicles, tyre smoke, drifting, collision or deformation.`;

interface AppConfig {
  falConfigured: boolean;
  falKeySource: "session" | "local-file" | "environment" | "none";
  falKeyVerification: "unverified" | "accepted" | "rejected";
  falKeyLocked: boolean;
  falKeyRemovalLocked: boolean;
  prototype: boolean;
  submissionEligible: boolean;
  falEndpoint: string;
  falEstimatedPricePerSecondUsd: number;
  falResolution: string;
  falAudioSetting: string;
  output: {
    width: number;
    height: number;
    fps: number;
    rendererVersion: string;
  };
}

type FalKeyResponse = Pick<
  AppConfig,
  | "falConfigured"
  | "falKeySource"
  | "falKeyVerification"
  | "falKeyLocked"
  | "falKeyRemovalLocked"
>;

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if ((init?.method ?? "GET").toUpperCase() !== "GET") {
    headers.set("X-Inkbridge-Prototype", "local-ui");
  }
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new Error("Could not reach the local INKBRIDGE server. Check that it is running and try again.");
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (!response.ok) throw new Error(`Local request failed (${response.status})`);
    throw new Error("The local INKBRIDGE server returned an unreadable response. Try again.");
  }
  if (!response.ok) throw new Error(apiErrorMessage(payload, response.status));
  return payload as T;
}

function formatTime(value: number): string {
  const seconds = Math.max(0, value);
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
}

function formatFrame(value: number): string {
  return `F${String(frameForSeconds(value)).padStart(3, "0")}`;
}

function effectiveDuration(job: PublicJob): number {
  const sourceDuration = job.source.duration ?? 6;
  return job.styled?.duration
    ? Math.min(sourceDuration, job.styled.duration)
    : sourceDuration;
}

function normaliseTransition(transition: TransitionSpec, duration: number): TransitionSpec {
  const lastFrame = finalFrameSeconds(duration);
  const effect = transition.effect ?? "brush-shift";
  const panelHoldFrames = Math.max(8, Math.min(12, transition.panelHoldFrames ?? 10));
  let endSeconds = Math.min(lastFrame, snapSecondsToFrame(transition.endSeconds));
  let startSeconds = Math.max(0, snapSecondsToFrame(transition.startSeconds));
  if (endSeconds - startSeconds < 0.2) {
    startSeconds = Math.max(0, snapSecondsToFrame(endSeconds - 0.2));
  }
  if (endSeconds - startSeconds < 0.2) {
    endSeconds = Math.min(lastFrame, snapSecondsToFrame(startSeconds + 0.2));
  }
  const minimumGapFrames = effect === "panel-break" ? panelHoldFrames + 4 : 5;
  const lastFrameNumber = frameForSeconds(lastFrame);
  let startFrame = frameForSeconds(startSeconds);
  let endFrame = frameForSeconds(endSeconds);
  if (endFrame - startFrame < minimumGapFrames) {
    if (startFrame + minimumGapFrames <= lastFrameNumber) {
      endFrame = startFrame + minimumGapFrames;
    } else {
      startFrame = Math.max(0, endFrame - minimumGapFrames);
    }
    startSeconds = secondsForFrame(startFrame);
    endSeconds = secondsForFrame(endFrame);
  }
  return {
    ...transition,
    effect,
    panelHoldFrames,
    startSeconds,
    endSeconds,
  };
}

function defaultSeed(id: string): number {
  return Number.parseInt(id.replaceAll("-", "").slice(0, 8), 16) & 0x7fffffff;
}

function sameTransition(left: TransitionSpec, right: TransitionSpec): boolean {
  return (
    left.effect === right.effect &&
    left.direction === right.direction &&
    left.wipeDirection === right.wipeDirection &&
    left.panelHoldFrames === right.panelHoldFrames &&
    Math.abs(left.startSeconds - right.startSeconds) < 0.0001 &&
    Math.abs(left.endSeconds - right.endSeconds) < 0.0001 &&
    Math.abs(left.feather - right.feather) < 0.0001
  );
}

function formatElapsed(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatEventTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Time unavailable"
    : date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function falVisualState(config: AppConfig | null): "offline" | "unverified" | "accepted" | "rejected" {
  if (!config?.falConfigured) return "offline";
  if (config.falKeyVerification === "accepted") return "accepted";
  if (config.falKeyVerification === "rejected") return "rejected";
  return "unverified";
}

function waitForMediaMetadata(video: HTMLVideoElement): Promise<void> {
  if (video.readyState >= HTMLMediaElement.HAVE_METADATA) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanUp = () => {
      video.removeEventListener("loadedmetadata", loaded);
      video.removeEventListener("error", failed);
    };
    const loaded = () => {
      cleanUp();
      resolve();
    };
    const failed = () => {
      cleanUp();
      reject(new Error("A preview layer could not be loaded."));
    };
    video.addEventListener("loadedmetadata", loaded, { once: true });
    video.addEventListener("error", failed, { once: true });
  });
}

async function seekMedia(video: HTMLVideoElement, time: number): Promise<void> {
  await waitForMediaMetadata(video);
  if (Math.abs(video.currentTime - time) < 0.01) return;
  await new Promise<void>((resolve, reject) => {
    const cleanUp = () => {
      video.removeEventListener("seeked", seeked);
      video.removeEventListener("error", failed);
    };
    const seeked = () => {
      cleanUp();
      resolve();
    };
    const failed = () => {
      cleanUp();
      reject(new Error("The preview could not seek to the requested frame."));
    };
    video.addEventListener("seeked", seeked, { once: true });
    video.addEventListener("error", failed, { once: true });
    video.currentTime = time;
  });
}

function statusLabel(status: PublicJob["status"]): string {
  return status.replaceAll("_", " ");
}

function falKeyStatusLabel(config: AppConfig | null): string {
  if (!config) return "Checking fal connection";
  if (!config.falConfigured) return "Not connected";
  if (config.falKeyVerification === "accepted") return "Accepted by fal";
  if (config.falKeyVerification === "rejected") return "Rejected by fal";
  return "Key loaded — not yet verified";
}

function falKeySourceLabel(config: AppConfig | null): string {
  if (!config?.falConfigured) return "No key is loaded";
  if (config.falKeySource === "session") return "Local server session";
  if (config.falKeySource === "local-file") return "Saved in .env.local";
  return "Server environment";
}

function compactFalKeyStatus(config: AppConfig | null): string {
  if (!config) return "fal: Checking";
  if (!config.falConfigured) return "fal: Not connected";
  if (config.falKeyVerification === "rejected") return "fal: Key rejected";
  if (config.falKeyVerification === "accepted") return "fal: Connected";
  return "fal: Key loaded";
}

function ArrowIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 12h14M14 7l5 5-5 5" />
    </svg>
  );
}

function FilmIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <path d="M8 5v14M16 5v14M3 9h5M16 9h5M3 15h5M16 15h5" />
    </svg>
  );
}

export function InkbridgeStudio() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [job, setJob] = useState<PublicJob | null>(null);
  const [transition, setTransition] = useState<TransitionSpec>({
    effect: "brush-shift",
    direction: "action-to-ink",
    wipeDirection: "left-to-right",
    startSeconds: 2,
    endSeconds: 3.5,
    feather: 0.1,
    panelHoldFrames: 10,
  });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [sourceFileName, setSourceFileName] = useState<string | null>(null);
  const [referenceFileName, setReferenceFileName] = useState<string | null>(null);
  const [falSeed, setFalSeed] = useState("");
  const [costAcknowledged, setCostAcknowledged] = useState(false);
  const [uncertainRetryAcknowledged, setUncertainRetryAcknowledged] = useState(false);
  const [falKeyBusy, setFalKeyBusy] = useState(false);
  const [falKeyError, setFalKeyError] = useState<string | null>(null);
  const [showFalKey, setShowFalKey] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [playbackMutedFallback, setPlaybackMutedFallback] = useState(false);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [alignmentMode, setAlignmentMode] = useState<"off" | "onion" | "difference">("off");
  const [recentJobs, setRecentJobs] = useState<PublicJob[]>([]);
  const [recentJobsError, setRecentJobsError] = useState<string | null>(null);
  const [restoringJob, setRestoringJob] = useState(true);
  const [clock, setClock] = useState(() => Date.now());
  const [lastPollAt, setLastPollAt] = useState<string | null>(null);
  const [panelHoldVisual, setPanelHoldVisual] = useState(false);
  const sourceVideo = useRef<HTMLVideoElement>(null);
  const styledVideo = useRef<HTMLVideoElement>(null);
  const falKeyDialog = useRef<HTMLDialogElement>(null);
  const falKeyForm = useRef<HTMLFormElement>(null);
  const falKeyInput = useRef<HTMLInputElement>(null);
  const panelHoldTimer = useRef<number | null>(null);
  const panelHoldHandled = useRef(false);
  const panelScrubTimeline = useRef<number | null>(null);
  const playbackSyncing = useRef(false);

  const refreshConfig = () =>
    api<AppConfig>("/api/config")
      .then(setConfig)
      .catch((reason) => setError(reason instanceof Error ? reason.message : "Could not load settings"));

  const refreshRecentJobs = () =>
    api<{ jobs: PublicJob[] }>("/api/jobs")
      .then((payload) => {
        setRecentJobs(payload.jobs.slice(0, 8));
        setRecentJobsError(null);
      })
      .catch((reason) => {
        setRecentJobsError(reason instanceof Error ? reason.message : "Recent shots could not be loaded");
      });

  const activateJob = (nextJob: PublicJob) => {
    if (sourceVideo.current) {
      sourceVideo.current.pause();
      sourceVideo.current.muted = false;
    }
    styledVideo.current?.pause();
    setJob(nextJob);
    setTransition(normaliseTransition(nextJob.transition, effectiveDuration(nextJob)));
    setFalSeed(String(nextJob.fal?.input.seed ?? defaultSeed(nextJob.id)));
    setError(nextJob.error ?? null);
    setPlaybackError(null);
    setPlaybackMutedFallback(false);
    setPreviewPlaying(false);
    setPreviewMuted(false);
    setUncertainRetryAcknowledged(false);
    setAlignmentMode("off");
    setCurrentTime(0);
    panelScrubTimeline.current = null;
    window.localStorage.setItem("inkbridge:lastJob", nextJob.id);
    window.history.replaceState(null, "", `/?job=${nextJob.id}`);
  };

  useEffect(() => {
    void refreshConfig();
    void refreshRecentJobs();
    const requestedJob = new URLSearchParams(window.location.search).get("job");
    const previousJob = requestedJob || window.localStorage.getItem("inkbridge:lastJob");
    if (previousJob) {
      api<{ job: PublicJob }>(`/api/jobs/${previousJob}`)
        .then((payload) => activateJob(payload.job))
        .catch(() => {
          window.localStorage.removeItem("inkbridge:lastJob");
          window.history.replaceState(null, "", "/");
        })
        .finally(() => setRestoringJob(false));
      return;
    }
    const readyTimer = window.setTimeout(() => setRestoringJob(false), 0);
    return () => window.clearTimeout(readyTimer);
  }, []);

  const activeJobId = job?.id;
  const activeJobStatus = job?.status;
  const activePollFailures = job?.fal?.pollFailures ?? 0;
  const activeRemoteUnresolved = Boolean(
    job?.mode === "fal" &&
    !job.styled &&
    ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"].includes(job.fal?.queueStatus ?? ""),
  );
  const activeNeedsPolling = Boolean(
    activeJobStatus &&
    (["submitting", "queued", "in_progress", "cancelling"].includes(activeJobStatus) ||
      activeRemoteUnresolved),
  );
  useEffect(() => {
    if (
      !activeJobId ||
      !activeNeedsPolling ||
      activePollFailures >= 4 ||
      config?.falKeyVerification === "rejected" ||
      !activeJobStatus
    ) {
      return;
    }
    let cancelled = false;
    let running = false;
    const poll = async () => {
      if (running || cancelled) return;
      running = true;
      try {
        const payload = await api<{ job: PublicJob }>(`/api/jobs/${activeJobId}/status`, {
          method: "POST",
        });
        if (!cancelled) {
          setJob(payload.job);
          setError(payload.job.error ?? null);
          setLastPollAt(new Date().toISOString());
        }
      } catch (reason) {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : "Status check failed");
          void refreshConfig();
        }
      } finally {
        running = false;
      }
    };
    void poll();
    const timer = window.setInterval(poll, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [
    activeJobId,
    activeJobStatus,
    activeNeedsPolling,
    activePollFailures,
    config?.falKeyVerification,
  ]);

  useEffect(() => {
    if (!activeJobStatus || !activeNeedsPolling) {
      return;
    }
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeJobStatus, activeNeedsPolling]);

  useEffect(() => () => {
    if (panelHoldTimer.current !== null) window.clearTimeout(panelHoldTimer.current);
  }, []);

  useEffect(() => {
    panelHoldHandled.current = false;
    panelScrubTimeline.current = null;
    if (panelHoldTimer.current !== null) {
      window.clearTimeout(panelHoldTimer.current);
      panelHoldTimer.current = null;
    }
  }, [transition.effect, transition.startSeconds, transition.panelHoldFrames]);

  const duration = job ? effectiveDuration(job) : 6;
  const lastFrameTime = finalFrameSeconds(duration);
  const startFrame = frameForSeconds(transition.startSeconds);
  const endFrame = frameForSeconds(transition.endSeconds);
  const finalFrame = frameForSeconds(lastFrameTime);
  const panelHoldEndFrame = Math.min(finalFrame, startFrame + transition.panelHoldFrames);
  const panelRevealStartTime = secondsForFrame(panelHoldEndFrame);
  const progress = useMemo(
    () => transitionProgress(
      currentTime,
      transition.effect === "panel-break" ? panelRevealStartTime : transition.startSeconds,
      transition.endSeconds,
    ),
    [currentTime, panelRevealStartTime, transition.effect, transition.endSeconds, transition.startSeconds],
  );
  const boundary = transition.wipeDirection === "left-to-right" ? progress * 100 : 100 - progress * 100;
  const renderIsStale = Boolean(job?.render && !sameTransition(transition, job.transition));
  const operationActive = Boolean(
    job && (
      ["simulating", "submitting", "queued", "in_progress", "cancelling", "rendering"].includes(job.status) ||
      activeRemoteUnresolved
    ),
  );
  const pollingPaused = activeNeedsPolling && activePollFailures >= 4;
  const minimumTransitionGapFrames = transition.effect === "panel-break"
    ? transition.panelHoldFrames + 4
    : 5;
  const panelBreakActive = transition.effect === "panel-break" &&
    (panelHoldVisual || (frameForSeconds(currentTime) >= startFrame && frameForSeconds(currentTime) < panelHoldEndFrame));
  const sourceDuration = job?.source.duration;
  const styledDuration = job?.styled?.duration;
  const sourceFps = job?.source.fps;
  const styledFps = job?.styled?.fps;
  const durationDelta = sourceDuration !== undefined && styledDuration !== undefined
    ? styledDuration - sourceDuration
    : null;
  const fpsDelta = sourceFps !== undefined && styledFps !== undefined ? styledFps - sourceFps : null;
  const estimatedOffsetFrames = durationDelta === null ? null : Math.round(Math.abs(durationDelta) * OUTPUT_FPS);
  const alignmentMetadataReady = durationDelta !== null && fpsDelta !== null &&
    Math.abs(durationDelta) <= 1 / OUTPUT_FPS && Math.abs(fpsDelta) <= 0.1;
  const queueStartedAt = job?.fal?.submittedAt ?? job?.updatedAt;
  const queueElapsed = queueStartedAt ? formatElapsed(clock - new Date(queueStartedAt).getTime()) : "—";
  const queueLastCheck = job?.fal?.lastCheckedAt ?? lastPollAt;
  const falState = falVisualState(config);
  const lifecycleEvents = job?.events?.length
    ? job.events
    : (job?.fal?.statusHistory ?? []).map((event) => ({
        at: event.checkedAt,
        stage: "fal queue",
        message: event.status.replaceAll("_", " "),
      }));
  const estimatedFalCost =
    (job?.source.duration ?? 0) * (config?.falEstimatedPricePerSecondUsd ?? 0.1);
  const parsedFalSeed = Number(falSeed);
  const falSeedIsValid =
    falSeed.trim() !== "" &&
    Number.isInteger(parsedFalSeed) &&
    parsedFalSeed >= 0 &&
    parsedFalSeed <= 2_147_483_647;
  const uncertainRetryRequired = Boolean(job?.submissionOutcomeUnknown);
  const falKeyChangesLocked = Boolean(
    falKeyBusy || config?.falKeyLocked || busy === "Submitting to fal",
  );
  const falKeyRemovalLocked = Boolean(
    falKeyBusy || config?.falKeyRemovalLocked || busy === "Submitting to fal",
  );

  const openFalKeyDialog = () => {
    setFalKeyError(null);
    setShowFalKey(false);
    falKeyForm.current?.reset();
    if (falKeyInput.current) falKeyInput.current.value = "";
    if (!falKeyDialog.current?.open) falKeyDialog.current?.showModal();
    void refreshConfig();
  };

  const clearFalKeyForm = () => {
    falKeyForm.current?.reset();
    if (falKeyInput.current) falKeyInput.current.value = "";
    setShowFalKey(false);
    setFalKeyError(null);
  };

  const closeFalKeyDialog = () => {
    if (falKeyBusy) return;
    clearFalKeyForm();
    falKeyDialog.current?.close();
  };

  const saveFalKey = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const key = String(formData.get("fal-key") ?? "");
    const persistence = String(formData.get("fal-key-persistence") ?? "session");
    setFalKeyBusy(true);
    setFalKeyError(null);
    try {
      const result = await api<FalKeyResponse>("/api/config/fal-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, persistence }),
      });
      setConfig((current) => current ? { ...current, ...result } : current);
      setCostAcknowledged(false);
      if (falKeyInput.current) falKeyInput.current.value = "";
      falKeyDialog.current?.close();
      clearFalKeyForm();
    } catch (reason) {
      setFalKeyError(reason instanceof Error ? reason.message : "Could not save the fal key");
      if (falKeyInput.current) falKeyInput.current.value = "";
      falKeyInput.current?.focus();
    } finally {
      setFalKeyBusy(false);
    }
  };

  const removeFalKey = async () => {
    if (!window.confirm("Remove the current local fal key setting?")) return;
    setFalKeyBusy(true);
    setFalKeyError(null);
    try {
      const result = await api<FalKeyResponse>("/api/config/fal-key", { method: "DELETE" });
      setConfig((current) => current ? { ...current, ...result } : current);
      setCostAcknowledged(false);
      falKeyDialog.current?.close();
      clearFalKeyForm();
    } catch (reason) {
      setFalKeyError(reason instanceof Error ? reason.message : "Could not remove the fal key");
    } finally {
      setFalKeyBusy(false);
    }
  };

  const run = async (
    label: string,
    action: () => Promise<{ job: PublicJob }>,
    resetTransition = false,
  ) => {
    setBusy(label);
    setError(null);
    try {
      const payload = await action();
      setJob(payload.job);
      setError(payload.job.error ?? null);
      window.localStorage.setItem("inkbridge:lastJob", payload.job.id);
      window.history.replaceState(null, "", `/?job=${payload.job.id}`);
      void refreshRecentJobs();
      if (resetTransition) {
        sourceVideo.current?.pause();
        styledVideo.current?.pause();
        setTransition(normaliseTransition(payload.job.transition, effectiveDuration(payload.job)));
        setFalSeed(String(payload.job.fal?.input.seed ?? defaultSeed(payload.job.id)));
        setCostAcknowledged(false);
        setUncertainRetryAcknowledged(false);
        setCurrentTime(0);
        setPlaybackError(null);
        setPlaybackMutedFallback(false);
        setPreviewPlaying(false);
        setPreviewMuted(false);
        setAlignmentMode("off");
        panelScrubTimeline.current = null;
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unexpected error");
    } finally {
      setBusy(null);
      if (label === "Submitting to fal") void refreshConfig();
    }
  };

  const createJob = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    await run(
      "Preparing source",
      () =>
        api<{ job: PublicJob }>("/api/jobs", {
          method: "POST",
          body: new FormData(form),
        }),
      true,
    );
  };

  const syncStyled = () => {
    if (!sourceVideo.current || !styledVideo.current) return;
    if (Math.abs(styledVideo.current.currentTime - sourceVideo.current.currentTime) > 0.08) {
      styledVideo.current.currentTime = sourceVideo.current.currentTime;
    }
  };

  const beginPlayback = async () => {
    if (!styledVideo.current || !sourceVideo.current || playbackSyncing.current) return;
    playbackSyncing.current = true;
    setPlaybackError(null);
    try {
      await seekMedia(styledVideo.current, sourceVideo.current.currentTime);
      await styledVideo.current.play();
      setPreviewPlaying(true);
    } catch (reason) {
      sourceVideo.current.pause();
      setPreviewPlaying(false);
      setPlaybackError(
        reason instanceof Error
          ? reason.message
          : "The browser blocked synchronised preview playback.",
      );
    } finally {
      playbackSyncing.current = false;
    }
  };

  const handleSourcePause = () => {
    styledVideo.current?.pause();
    if (panelHoldTimer.current === null) setPreviewPlaying(false);
  };

  const clearPanelHoldPreview = () => {
    panelHoldHandled.current = false;
    panelScrubTimeline.current = null;
    setPanelHoldVisual(false);
    if (panelHoldTimer.current !== null) {
      window.clearTimeout(panelHoldTimer.current);
      panelHoldTimer.current = null;
    }
  };

  const playBothAt = async (time: number) => {
    if (!sourceVideo.current || !styledVideo.current) return;
    panelScrubTimeline.current = null;
    playbackSyncing.current = true;
    setPlaybackError(null);
    setPlaybackMutedFallback(false);
    const source = sourceVideo.current;
    const styled = styledVideo.current;
    source.pause();
    styled.pause();
    try {
      if (
        source.readyState < HTMLMediaElement.HAVE_METADATA ||
        styled.readyState < HTMLMediaElement.HAVE_METADATA
      ) {
        throw new Error("The preview layers are still loading. Try again in a moment.");
      }
      source.currentTime = time;
      styled.currentTime = time;
      setCurrentTime(time);
      // Invoke both play calls before awaiting either one. This preserves the
      // user-activation window from the preview button click.
      const sourcePlayback = source.play();
      const styledPlayback = styled.play();
      try {
        await Promise.all([sourcePlayback, styledPlayback]);
      } catch (reason) {
        const autoplayDenied =
          reason instanceof DOMException && reason.name === "NotAllowedError" ||
          reason instanceof Error && reason.message.toLowerCase().includes("user didn't interact");
        if (!autoplayDenied) throw reason;
        source.muted = true;
        styled.muted = true;
        setPreviewMuted(true);
        await Promise.all([source.play(), styled.play()]);
        setPlaybackMutedFallback(true);
      }
      setPreviewPlaying(true);
    } catch (reason) {
      source.pause();
      styled.pause();
      setPreviewPlaying(false);
      setPlaybackError(
        reason instanceof Error
          ? reason.message
          : "The browser blocked synchronised preview playback.",
      );
    } finally {
      playbackSyncing.current = false;
    }
  };

  const startPanelHold = (timelinePosition = transition.startSeconds) => {
    const source = sourceVideo.current;
    const styled = styledVideo.current;
    if (!source || !styled || transition.effect !== "panel-break") return;
    const holdEnd = Math.min(lastFrameTime, secondsForFrame(panelHoldEndFrame));
    const holdTimelinePosition = Math.max(
      transition.startSeconds,
      Math.min(timelinePosition, holdEnd),
    );
    panelHoldHandled.current = true;
    panelScrubTimeline.current = null;
    source.pause();
    styled.pause();
    source.currentTime = transition.startSeconds;
    styled.currentTime = transition.startSeconds;
    setCurrentTime(holdTimelinePosition);
    setPreviewPlaying(true);
    setPanelHoldVisual(true);
    panelHoldTimer.current = window.setTimeout(() => {
      panelHoldTimer.current = null;
      setPanelHoldVisual(false);
      void playBothAt(holdEnd);
    }, Math.max(0, holdEnd - holdTimelinePosition) * 1000);
  };

  const handleTimeUpdate = () => {
    const source = sourceVideo.current;
    const styled = styledVideo.current;
    if (!source || !styled) return;
    if (source.paused && panelScrubTimeline.current !== null) {
      setCurrentTime(panelScrubTimeline.current);
      return;
    }
    panelScrubTimeline.current = null;
    const time = Math.min(lastFrameTime, source.currentTime);
    setCurrentTime(time);
    syncStyled();

    if (time < transition.startSeconds - 1 / OUTPUT_FPS) {
      panelHoldHandled.current = false;
    }
    const holdEnd = Math.min(lastFrameTime, secondsForFrame(panelHoldEndFrame));
    if (
      transition.effect !== "panel-break" ||
      panelHoldHandled.current ||
      panelHoldTimer.current !== null ||
      source.paused ||
      time < transition.startSeconds ||
      time >= holdEnd
    ) {
      return;
    }

    startPanelHold(time);
  };

  const updateStart = (value: number) => {
    clearPanelHoldPreview();
    setTransition((current) => {
      const minimumGap = current.effect === "panel-break"
        ? current.panelHoldFrames + 4
        : 5;
      return {
        ...current,
        startSeconds: secondsForFrame(Math.max(
          0,
          Math.min(frameForSeconds(value), frameForSeconds(current.endSeconds) - minimumGap),
        )),
      };
    });
  };

  const updateEnd = (value: number) => {
    clearPanelHoldPreview();
    setTransition((current) => {
      const minimumGap = current.effect === "panel-break"
        ? current.panelHoldFrames + 4
        : 5;
      return {
        ...current,
        endSeconds: secondsForFrame(Math.min(
          finalFrame,
          Math.max(frameForSeconds(value), frameForSeconds(current.startSeconds) + minimumGap),
        )),
      };
    });
  };

  const updateStartFrame = (frame: number) => {
    if (!Number.isFinite(frame)) return;
    updateStart(secondsForFrame(Math.max(0, Math.min(Math.round(frame), endFrame - minimumTransitionGapFrames))));
  };

  const updateEndFrame = (frame: number) => {
    if (!Number.isFinite(frame)) return;
    updateEnd(secondsForFrame(Math.min(finalFrame, Math.max(Math.round(frame), startFrame + minimumTransitionGapFrames))));
  };

  const enablePanelBreak = () => {
    clearPanelHoldPreview();
    setTransition((current) => {
      const currentStart = frameForSeconds(current.startSeconds);
      const currentEnd = frameForSeconds(current.endSeconds);
      const minimumGap = current.panelHoldFrames + 4;
      if (currentEnd - currentStart >= minimumGap) return { ...current, effect: "panel-break" };
      if (currentStart + minimumGap <= finalFrame) {
        return { ...current, effect: "panel-break", endSeconds: secondsForFrame(currentStart + minimumGap) };
      }
      return { ...current, effect: "panel-break", startSeconds: secondsForFrame(Math.max(0, currentEnd - minimumGap)) };
    });
  };

  const updatePanelHoldFrames = (frames: number) => {
    clearPanelHoldPreview();
    const holdFrames = Math.max(8, Math.min(12, Math.round(frames)));
    setTransition((current) => {
      const currentStart = frameForSeconds(current.startSeconds);
      const currentEnd = frameForSeconds(current.endSeconds);
      const minimumGap = holdFrames + 4;
      if (currentEnd - currentStart >= minimumGap) return { ...current, panelHoldFrames: holdFrames };
      if (currentStart + minimumGap <= finalFrame) {
        return { ...current, panelHoldFrames: holdFrames, endSeconds: secondsForFrame(currentStart + minimumGap) };
      }
      return {
        ...current,
        panelHoldFrames: holdFrames,
        startSeconds: secondsForFrame(Math.max(0, currentEnd - minimumGap)),
      };
    });
  };

  const previewTransition = async () => {
    if (!sourceVideo.current || !styledVideo.current) return;
    if (panelHoldTimer.current !== null) {
      window.clearTimeout(panelHoldTimer.current);
      panelHoldTimer.current = null;
    }
    panelHoldHandled.current = false;
    setPanelHoldVisual(false);
    const previewStart = Math.max(0, transition.startSeconds - 0.6);
    await playBothAt(previewStart);
    const source = sourceVideo.current;
    if (
      source &&
      !source.paused &&
      transition.effect === "panel-break" &&
      source.currentTime < transition.startSeconds
    ) {
      const delay = Math.max(0, (transition.startSeconds - source.currentTime) * 1000);
      panelHoldTimer.current = window.setTimeout(() => {
        panelHoldTimer.current = null;
        startPanelHold();
      }, delay);
    }
  };

  const pausePreview = () => {
    clearPanelHoldPreview();
    sourceVideo.current?.pause();
    styledVideo.current?.pause();
    setPreviewPlaying(false);
  };

  const togglePreviewPlayback = () => {
    const source = sourceVideo.current;
    if (!source) return;
    if (!source.paused || panelHoldTimer.current !== null || previewPlaying) {
      pausePreview();
      return;
    }
    const playFrom = currentTime >= lastFrameTime - 1 / OUTPUT_FPS ? 0 : currentTime;
    void playBothAt(playFrom);
  };

  const seekPreviewFrame = (frame: number) => {
    const time = secondsForFrame(Math.max(0, Math.min(finalFrame, Math.round(frame))));
    pausePreview();
    const mediaTime = transition.effect === "panel-break"
      ? panelPreviewMediaTime(
          time,
          transition.startSeconds,
          transition.panelHoldFrames,
          OUTPUT_FPS,
        )
      : time;
    panelScrubTimeline.current = mediaTime === time ? null : time;
    if (sourceVideo.current) sourceVideo.current.currentTime = mediaTime;
    if (styledVideo.current) styledVideo.current.currentTime = mediaTime;
    setCurrentTime(time);
  };

  const togglePreviewMute = () => {
    const source = sourceVideo.current;
    if (!source) return;
    source.muted = !source.muted;
    setPreviewMuted(source.muted);
    if (!source.muted) setPlaybackMutedFallback(false);
  };

  const reset = () => {
    sourceVideo.current?.pause();
    styledVideo.current?.pause();
    setJob(null);
    window.localStorage.removeItem("inkbridge:lastJob");
    window.history.replaceState(null, "", "/");
    setCurrentTime(0);
    setError(null);
    setPlaybackError(null);
    setPlaybackMutedFallback(false);
    setPreviewPlaying(false);
    setPreviewMuted(false);
    panelScrubTimeline.current = null;
    setUncertainRetryAcknowledged(false);
    setCostAcknowledged(false);
    void refreshRecentJobs();
  };

  const deleteCurrentJob = async () => {
    if (!job) return;
    if (!window.confirm("Delete this shot and all of its local source, styled and rendered files?")) {
      return;
    }
    setBusy("Deleting local files");
    setError(null);
    try {
      await api<{ deleted: true }>(`/api/jobs/${job.id}`, { method: "DELETE" });
      reset();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete local files");
    } finally {
      setBusy(null);
    }
  };

  const openRecentJob = async (id: string) => {
    setBusy("Opening local shot");
    setError(null);
    try {
      const payload = await api<{ job: PublicJob }>(`/api/jobs/${id}`);
      activateJob(payload.job);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not open the local shot");
    } finally {
      setBusy(null);
    }
  };

  const deleteRecentJob = async (recentJob: PublicJob) => {
    if (!window.confirm(`Delete shot ${recentJob.id.slice(0, 8)} and all of its local files?`)) return;
    setBusy("Deleting local files");
    setError(null);
    try {
      await api<{ deleted: true }>(`/api/jobs/${recentJob.id}`, { method: "DELETE" });
      await refreshRecentJobs();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not delete local files");
    } finally {
      setBusy(null);
    }
  };

  const cancelFalGeneration = () => {
    if (!job) return;
    void run("Cancelling fal generation", () =>
      api<{ job: PublicJob }>(`/api/jobs/${job.id}/cancel`, { method: "POST" }));
  };

  const retryFalStatus = () => {
    if (!job) return;
    void run("Checking retained fal request", () =>
      api<{ job: PublicJob }>(`/api/jobs/${job.id}/status`, { method: "POST" }));
  };

  const createStyleVersion = () => {
    if (!job) return;
    void run(
      "Creating style version",
      () => api<{ job: PublicJob }>(`/api/jobs/${job.id}/duplicate`, { method: "POST" }),
      true,
    );
  };

  const submitFalGenerationFromUi = () => {
    if (
      !job ||
      !costAcknowledged ||
      (uncertainRetryRequired && !uncertainRetryAcknowledged)
    ) return;
    const approvedCost = costAcknowledged;
    const approvedUncertainRetry = uncertainRetryAcknowledged;
    setCostAcknowledged(false);
    setUncertainRetryAcknowledged(false);
    void run("Submitting to fal", () =>
      api<{ job: PublicJob }>(`/api/jobs/${job.id}/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seed: parsedFalSeed,
          costAcknowledged: approvedCost,
          confirmedNoActiveFalRequest: approvedUncertainRetry,
        }),
      }));
  };

  const showRestoringJob = restoringJob && !job;

  return (
    <main aria-busy={Boolean(busy) || showRestoringJob}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="INKBRIDGE home">
          <span className="brand-mark">IB</span>
          <span>INKBRIDGE</span>
        </a>
        <div className="topbar-actions">
          <div className="topbar-meta">
            <span className="prototype-dot" />
            Local prototype
          </div>
          <button
            className={`fal-key-button ${falState}`}
            type="button"
            onClick={openFalKeyDialog}
            aria-label={`${compactFalKeyStatus(config)}. ${config?.falConfigured ? "Manage fal key" : "Connect fal key"}`}
          >
            <span className="fal-key-dot" aria-hidden="true" />
            <span>{compactFalKeyStatus(config)}</span>
            <strong>{config?.falConfigured ? "Manage" : "Connect"}</strong>
          </button>
        </div>
      </header>

      <div className="eligibility-banner">
        <strong>Pre-hack learning build</strong>
        <span>This repository is not submission eligible and must not be reused after kickoff.</span>
      </div>

      <section className={`hero ${job ? "hero-workspace" : ""}`} id="top">
        <div>
          <p className="eyebrow">Frame-accurate style transitions</p>
          <h1>{showRestoringJob
            ? "Restoring your local shot."
            : job
              ? "Direct the shift."
              : "Choose the exact moment reality becomes ink."}</h1>
        </div>
        <div className="hero-side">
          <p className="hero-copy">
            {showRestoringJob
              ? "Checking the retained local workspace before showing its current state."
              : job
                ? "Preview the frame-aligned timing, then render the final procedural transition treatment."
                : "Generate a synchronised AI-styled layer through fal, then direct the transition with a deterministic dry-brush reveal rather than leaving timing to the model."}
          </p>
          <ol className="progress-rail" aria-label="INKBRIDGE workflow">
            <li className={showRestoringJob ? "" : job ? "complete" : "active"}>Source</li>
            <li className={job?.styled ? "complete" : job ? "active" : ""}>Style</li>
            <li className={job?.render ? "complete" : job?.styled ? "active" : ""}>Transition</li>
            <li className={job?.render ? "complete" : ""}>Export</li>
          </ol>
          {!job && !showRestoringJob && (
            <button
              className="hero-demo-button"
              type="button"
              disabled={Boolean(busy)}
              onClick={() => run(
                "Building demonstration",
                () => api<{ job: PublicJob }>("/api/demo", { method: "POST" }),
                true,
              )}
            >Try the no-key demonstration <ArrowIcon /></button>
          )}
        </div>
      </section>

      {busy && (
        <div className="activity-panel" role="status" aria-live="polite">
          <span />
          <strong>{busy}</strong>
        </div>
      )}

      {error && (
        <div className="error-panel" role="alert">
          <strong>Could not complete that step.</strong>
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} aria-label="Dismiss error">×</button>
        </div>
      )}

      {showRestoringJob ? (
        <section className="restore-section" role="status" aria-live="polite">
          <span aria-hidden="true" />
          <strong>Restoring last local shot…</strong>
        </section>
      ) : !job ? (
        <>
        <section className="starter-grid">
          <form className="panel upload-panel" onSubmit={createJob}>
            <div className="panel-heading">
              <span className="step-number">01</span>
              <div>
                <p className="kicker">New shot</p>
                <h2>Bring the motion</h2>
              </div>
            </div>

            <label className="file-drop">
              <FilmIcon />
              <span className="file-title">Source video</span>
              <span>{sourceFileName ?? "16:9 MP4 or MOV · 2–10 seconds · up to 25 MB"}</span>
              <input
                name="source"
                type="file"
                accept="video/mp4,video/quicktime"
                required
                onChange={(event) => setSourceFileName(event.target.files?.[0]?.name ?? null)}
              />
            </label>

            <label className="field">
              <span>Ink reference <small>Optional</small></span>
              <input
                name="reference"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={(event) => setReferenceFileName(event.target.files?.[0]?.name ?? null)}
              />
              {referenceFileName && <small className="selected-file">Selected: {referenceFileName}</small>}
            </label>

            <label className="field">
              <span>Style instruction</span>
              <textarea name="prompt" defaultValue={DEFAULT_PROMPT} rows={7} required />
            </label>

            <button className="button primary" type="submit" disabled={Boolean(busy)}>
              {busy === "Preparing source" ? "Inspecting clip…" : "Create shot workspace"}
              <ArrowIcon />
            </button>

            <div className="or-divider"><span>or</span></div>

            <button
              className="button secondary"
              type="button"
              disabled={Boolean(busy)}
              onClick={() => run(
                "Building demonstration",
                () => api<{ job: PublicJob }>("/api/demo", { method: "POST" }),
                true,
              )}
            >
              {busy === "Building demonstration" ? "Building demonstration…" : "Load built-in demonstration"}
            </button>
          </form>

          <aside className="panel method-panel">
            <div className="method-visual" aria-hidden="true">
              <div className="visual-action"><span>ACTION</span></div>
              <div className="visual-ink"><span>INK</span></div>
              <div className="visual-stroke" />
            </div>
            <p className="kicker">One shot, two states</p>
            <h2>AI creates the alternate layer. You control the cut.</h2>
            <ol className="method-list">
              <li><span>1</span><p><strong>Generate</strong> a motion-matched ink version through fal.</p></li>
              <li><span>2</span><p><strong>Direct</strong> the transition window and brush direction.</p></li>
              <li><span>3</span><p><strong>Export</strong> the MP4 with its provenance record.</p></li>
            </ol>
            <div className={`fal-state ${falState}`}>
              <div>
                <span className="fal-state-dot" aria-hidden="true" />
                {falKeyStatusLabel(config)}
              </div>
              <button type="button" onClick={openFalKeyDialog}>
                {config?.falConfigured ? "Manage key" : "Connect fal"}
              </button>
            </div>
          </aside>
        </section>
        <section className="recent-section" aria-labelledby="recent-shots-title">
          <div className="recent-heading">
            <div>
              <p className="kicker">Local recovery</p>
              <h2 id="recent-shots-title">Recent shots</h2>
            </div>
            <p>Closing a shot returns here and keeps its files on this Mac.</p>
          </div>
          {recentJobsError && <p className="recent-error" role="status">{recentJobsError}</p>}
          {recentJobs.length > 0 ? (
            <div className="recent-grid">
              {recentJobs.map((recentJob) => (
                <article className="recent-card" key={recentJob.id}>
                  <video
                    src={recentJob.render?.url ?? recentJob.styled?.url ?? recentJob.source.url}
                    muted
                    playsInline
                    preload="metadata"
                    aria-label={`Preview for local shot ${recentJob.id.slice(0, 8)}`}
                  />
                  <div className="recent-card-body">
                    <span className={`status-pill status-${recentJob.status}`}>{statusLabel(recentJob.status)}</span>
                    <strong>Shot {recentJob.id.slice(0, 8)}</strong>
                    <small>{new Date(recentJob.updatedAt).toLocaleString()}</small>
                    <div className="recent-actions">
                      <button type="button" onClick={() => void openRecentJob(recentJob.id)}>Open</button>
                      <button className="destructive" type="button" onClick={() => void deleteRecentJob(recentJob)}>Delete</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            !recentJobsError && <p className="recent-empty">No local shots yet. Load the demonstration or create one above.</p>
          )}
        </section>
        </>
      ) : (
        <section className="workspace">
          <div className="job-strip">
            <div>
              <span className={`status-pill status-${job.status}`}>{statusLabel(job.status)}</span>
              <span className="job-id">Shot {job.id.slice(0, 8)}</span>
              <span className="job-mode">
                {job.mode === "fal" ? "fal.ai · WAN 2.7" : job.mode === "local-simulation" ? "Local simulation" : "Source ready"}
              </span>
            </div>
            <div className="job-actions">
              <button className="text-button" type="button" onClick={reset}>Return to start · keep files</button>
              <button
                className="text-button destructive"
                type="button"
                disabled={operationActive || Boolean(busy)}
                onClick={deleteCurrentJob}
              >Delete local files</button>
            </div>
          </div>

          {!job.styled ? (
            <div className="generation-grid">
              <div className="panel source-review">
                <p className="kicker">Source checked</p>
                <video src={job.source.url} controls playsInline aria-label="Validated source video" />
                <div className="media-facts">
                  <span>{job.source.width}×{job.source.height}</span>
                  <span>{job.source.fps?.toFixed(2)} fps</span>
                  <span>{job.source.duration?.toFixed(2)} seconds</span>
                </div>
              </div>
              <div className="panel generation-panel">
                <span className="step-number">02</span>
                <p className="kicker">Create the ink layer</p>
                <h2>Choose how to test the transformation.</h2>
                <p>
                  The local option is a non-AI monochrome simulation. It tests timing and export
                  without credits. fal runs the actual WAN video-style transformation.
                </p>
                {operationActive ? (
                  <div className="queue-panel" role="status" aria-live="polite">
                    <span className="queue-pulse" />
                    <div>
                      <strong>
                        {job.status === "simulating"
                          ? "Local simulation running"
                          : pollingPaused
                            ? "Automatic fal checks paused"
                          : job.status === "cancelling"
                            ? "Cancellation requested; still checking"
                            : "fal generation in progress"}
                      </strong>
                      <p>{job.fal?.queueStatus ? job.fal.queueStatus.replaceAll("_", " ").toLowerCase() : statusLabel(job.status)}</p>
                      {job.fal?.requestId && <code>{job.fal.requestId}</code>}
                      {job.mode === "fal" && (
                        <>
                          <dl className="queue-facts">
                            <div><dt>Elapsed</dt><dd>{queueElapsed}</dd></div>
                            <div><dt>Last check</dt><dd>{queueLastCheck ? formatEventTime(queueLastCheck) : "Waiting for first check"}</dd></div>
                          </dl>
                          <p className="queue-recovery">
                            {pollingPaused
                              ? "The paid request is still retained. Retry its status before considering another generation."
                              : job.status === "cancelling"
                                ? "fal may still complete an in-progress request after accepting cancellation. INKBRIDGE keeps checking until the request resolves."
                                : "This request ID and shot state are stored locally. Reload this shot URL to resume checking."}
                          </p>
                          {pollingPaused && (
                            <button
                              className="button secondary queue-retry"
                              type="button"
                              disabled={Boolean(busy)}
                              onClick={retryFalStatus}
                            >Retry retained request status</button>
                          )}
                          <button
                            className="button secondary queue-cancel"
                            type="button"
                            disabled={!job.fal?.requestId || job.status === "cancelling" || Boolean(busy)}
                            onClick={cancelFalGeneration}
                          >{job.status === "cancelling" ? "Cancellation requested — still checking" : "Cancel fal request"}</button>
                        </>
                      )}
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="fal-recipe" aria-label="fal generation recipe">
                      <div><span>Model</span><strong>{config?.falEndpoint ?? "fal-ai/wan/v2.7/edit-video"}</strong></div>
                      <div><span>Output</span><strong>{config?.falResolution ?? "720p"} · source audio</strong></div>
                      <div><span>Reference</span><strong>{job.reference ? "Attached" : "Prompt only"}</strong></div>
                      <div><span>Estimate</span><strong>US${estimatedFalCost.toFixed(2)}</strong></div>
                    </div>

                    <label className="seed-field">
                      <span>Reproducibility seed</span>
                      <input
                        type="number"
                        min="0"
                        max="2147483647"
                        step="1"
                        value={falSeed}
                        onChange={(event) => setFalSeed(event.target.value)}
                      />
                      {!falSeedIsValid && <small>Use a whole number from 0 to 2,147,483,647.</small>}
                    </label>

                    <label className="cost-consent">
                      <input
                        type="checkbox"
                        checked={costAcknowledged}
                        onChange={(event) => setCostAcknowledged(event.target.checked)}
                      />
                      <span>
                        I approve this estimated US${estimatedFalCost.toFixed(2)} request. Final billing is set by fal.
                      </span>
                    </label>

                    {uncertainRetryRequired && (
                      <label className="cost-consent uncertain-retry-consent">
                        <input
                          type="checkbox"
                          checked={uncertainRetryAcknowledged}
                          onChange={(event) => setUncertainRetryAcknowledged(event.target.checked)}
                        />
                        <span>
                          I checked the fal dashboard and confirmed there is no active request for this shot.
                          I understand retrying may otherwise create a second charge.
                        </span>
                      </label>
                    )}

                    <div className="readiness-card" aria-label="fal generation readiness">
                      <strong>
                        {config?.falConfigured && config.falKeyVerification !== "rejected" && falSeedIsValid && costAcknowledged && (!uncertainRetryRequired || uncertainRetryAcknowledged)
                          ? "Ready to generate"
                          : "Generation readiness"}
                      </strong>
                      <ul>
                        <li className="pass"><span aria-hidden="true">✓</span>Source media validated</li>
                        <li className={falState === "accepted" ? "pass" : falState === "unverified" ? "warn" : "fail"}>
                          <span aria-hidden="true">{falState === "accepted" ? "✓" : falState === "unverified" ? "!" : "×"}</span>
                          {falState === "accepted"
                            ? "fal key accepted"
                            : falState === "unverified"
                              ? "fal key loaded; acceptance is not verified until the request"
                              : falState === "rejected"
                                ? "fal key was rejected"
                                : "fal key required"}
                        </li>
                        <li className={falSeedIsValid ? "pass" : "fail"}><span aria-hidden="true">{falSeedIsValid ? "✓" : "×"}</span>Reproducibility seed valid</li>
                        <li className={costAcknowledged ? "pass" : "fail"}><span aria-hidden="true">{costAcknowledged ? "✓" : "×"}</span>Estimated cost approved</li>
                        {uncertainRetryRequired && (
                          <li className={uncertainRetryAcknowledged ? "pass" : "fail"}>
                            <span aria-hidden="true">{uncertainRetryAcknowledged ? "✓" : "×"}</span>
                            fal dashboard checked before retry
                          </li>
                        )}
                      </ul>
                    </div>

                    <button
                      className="button primary"
                      type="button"
                      disabled={
                        Boolean(busy) ||
                        !config?.falConfigured ||
                        config.falKeyVerification === "rejected" ||
                        !costAcknowledged ||
                        (uncertainRetryRequired && !uncertainRetryAcknowledged) ||
                        !falSeedIsValid
                      }
                      onClick={submitFalGenerationFromUi}
                    >
                      {busy === "Submitting to fal" ? "Submitting…" : "Generate with fal"}
                      <ArrowIcon />
                    </button>
                    {!config?.falConfigured && (
                      <div className="fal-key-callout">
                        <span>A fal key is required for AI generation.</span>
                        <button type="button" onClick={openFalKeyDialog}>Enter fal key</button>
                      </div>
                    )}
                    {config?.falKeyVerification === "rejected" && (
                      <div className="fal-key-callout rejected">
                        <span>fal rejected the loaded key.</span>
                        <button type="button" onClick={openFalKeyDialog}>Replace key</button>
                      </div>
                    )}
                    <small>
                      Estimate uses the published US$0.10 per second rate checked 18 July 2026. {" "}
                      <a href="https://fal.ai/models/fal-ai/wan/v2.7/edit-video" target="_blank" rel="noreferrer">Check current pricing</a>.
                      {" "}Uploaded and generated media request a seven-day expiry and use publicly accessible CDN URLs; fal retains request JSON for 30 days by default.
                    </small>
                    <button
                      className="button secondary"
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => run("Creating local simulation", () =>
                        api<{ job: PublicJob }>(`/api/jobs/${job.id}/simulate`, { method: "POST" }))}
                    >
                      {busy === "Creating local simulation" ? "Simulating…" : "Use local simulation — no credits"}
                    </button>

                    <details className="prompt-review">
                      <summary>Review style instruction</summary>
                      <p>{job.prompt}</p>
                    </details>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="editor-grid">
              <div className="preview-column monitor-section">
                <div className="preview-header">
                  <div>
                    <p className="kicker">Transition monitor</p>
                    <h2>{transition.effect === "panel-break" ? "Panel Break" : "Brush Shift"}</h2>
                  </div>
                  <div className="timecode">{formatTime(currentTime)} <span>/ {formatTime(duration)}</span></div>
                </div>

                <div className="alignment-toolbar" aria-label="Layer comparison mode">
                  <span>Alignment view</span>
                  <div className="segmented segmented-three">
                    {(["off", "onion", "difference"] as const).map((mode) => (
                      <button
                        key={mode}
                        className={alignmentMode === mode ? "active" : ""}
                        type="button"
                        aria-pressed={alignmentMode === mode}
                        onClick={() => setAlignmentMode(mode)}
                      >{mode === "off" ? "Transition" : mode === "onion" ? "Onion skin" : "Difference"}</button>
                    ))}
                  </div>
                </div>

                <div className={`composite-monitor ${panelBreakActive ? "panel-break-active" : ""} alignment-${alignmentMode}`}>
                  <video
                    ref={sourceVideo}
                    className="monitor-video monitor-base"
                    src={job.source.url}
                    playsInline
                    aria-label="Synchronous transition preview source layer"
                    onPlay={() => void beginPlayback()}
                    onPause={handleSourcePause}
                    onEnded={() => {
                      setPreviewPlaying(false);
                      setCurrentTime(lastFrameTime);
                    }}
                    onSeeking={syncStyled}
                    onTimeUpdate={handleTimeUpdate}
                    onVolumeChange={() => {
                      const muted = Boolean(sourceVideo.current?.muted);
                      setPreviewMuted(muted);
                      if (!muted) setPlaybackMutedFallback(false);
                    }}
                  />
                  <video
                    ref={styledVideo}
                    className="monitor-video monitor-overlay"
                    style={{
                      clipPath: alignmentMode === "off"
                        ? transitionClipPath(progress, transition.direction, transition.wipeDirection)
                        : "inset(0)",
                      maskImage:
                        alignmentMode === "off" && transition.effect === "brush-shift"
                          ? transitionMaskImage(
                              progress,
                              transition.direction,
                              transition.wipeDirection,
                              transition.feather,
                            )
                          : "none",
                      WebkitMaskImage:
                        alignmentMode === "off" && transition.effect === "brush-shift"
                          ? transitionMaskImage(
                              progress,
                              transition.direction,
                              transition.wipeDirection,
                              transition.feather,
                            )
                          : "none",
                    }}
                    src={job.styled.url}
                    muted
                    playsInline
                    tabIndex={-1}
                    aria-hidden="true"
                  />
                  {alignmentMode === "off" && transition.effect === "brush-shift" && progress > 0 && progress < 1 && (
                    <div
                      className="brush-boundary"
                      style={{
                        left: `${boundary}%`,
                        width: `${Math.max(2, transition.feather * 100)}%`,
                      }}
                    />
                  )}
                  {panelBreakActive && (
                    <div className="panel-break-grid" aria-hidden="true">
                      <span /><span /><span />
                    </div>
                  )}
                  <span className="monitor-state">
                    {alignmentMode !== "off"
                      ? `${alignmentMode.toUpperCase()} ALIGNMENT VIEW`
                      : panelBreakActive
                        ? `PANEL HOLD · ${transition.panelHoldFrames} FRAMES`
                        : transition.direction === "action-to-ink" ? "ACTION → INK" : "INK → ACTION"}
                  </span>
                </div>

                <div className="preview-transport" aria-label="Transition preview playback controls">
                  <button type="button" onClick={togglePreviewPlayback}>
                    {previewPlaying ? "Pause" : "Play"}
                  </button>
                  <label>
                    <span className="sr-only">Preview playhead frame</span>
                    <input
                      type="range"
                      min={0}
                      max={finalFrame}
                      step={1}
                      value={Math.min(finalFrame, frameForSeconds(currentTime))}
                      onChange={(event) => seekPreviewFrame(Number(event.currentTarget.value))}
                    />
                  </label>
                  <output aria-live="off">{formatFrame(Math.min(currentTime, lastFrameTime))}</output>
                  <button type="button" aria-pressed={previewMuted} onClick={togglePreviewMute}>
                    {previewMuted ? "Unmute" : "Mute"}
                  </button>
                </div>

                <p className="preview-note">
                  {alignmentMode === "off"
                    ? "Frame-locked timing guide with an approximate feathered brush mask. The FFmpeg export is authoritative for the exact mask and continuous source audio."
                    : "Diagnostic layer view only. It is not included in the export."}
                </p>
                {playbackError && <p className="playback-error" role="alert">Preview stopped: {playbackError}</p>}
                {playbackMutedFallback && (
                  <p className="playback-notice" role="status">
                    The browser blocked audio autoplay, so the timing preview is continuing muted.
                    Use the video sound control to restore audio.
                  </p>
                )}

                <div className="timeline-readout">
                  <div className="timeline-track">
                    <span className="timeline-live" />
                    <span
                      className="timeline-transition"
                      style={{
                        left: `${(transition.startSeconds / duration) * 100}%`,
                        width: `${((transition.endSeconds - transition.startSeconds) / duration) * 100}%`,
                      }}
                    />
                    <span
                      className="timeline-playhead"
                      style={{ left: `${(currentTime / duration) * 100}%` }}
                    />
                  </div>
                  <div className="timeline-states" aria-hidden="true">
                    <span>{transition.direction === "action-to-ink" ? "ACTION" : "INK"}</span>
                    <span>{transition.effect === "panel-break" ? "PANEL BREAK" : "BRUSH SHIFT"} · {formatFrame(transition.startSeconds)}–{formatFrame(transition.endSeconds)}</span>
                    <span>{transition.direction === "action-to-ink" ? "INK" : "ACTION"}</span>
                  </div>
                  <div className="timeline-labels"><span>0:00 · F000</span><span>{formatTime(lastFrameTime)} · {formatFrame(lastFrameTime)}</span></div>
                </div>

                <div className={`alignment-card ${alignmentMetadataReady ? "ready" : "warning"}`}>
                  <div>
                    <p className="kicker">Metadata check</p>
                    <h3>{alignmentMetadataReady ? "Metadata alignment ready" : "Review metadata alignment"}</h3>
                  </div>
                  <dl>
                    <div><dt>Duration delta</dt><dd>{durationDelta === null ? "Unavailable" : `${durationDelta >= 0 ? "+" : ""}${durationDelta.toFixed(3)} s`}</dd></div>
                    <div><dt>Frame-rate delta</dt><dd>{fpsDelta === null ? "Unavailable" : `${fpsDelta >= 0 ? "+" : ""}${fpsDelta.toFixed(2)} fps`}</dd></div>
                    <div><dt>End-offset estimate</dt><dd>{estimatedOffsetFrames === null ? "Unavailable" : `${estimatedOffsetFrames} frame${estimatedOffsetFrames === 1 ? "" : "s"}`}</dd></div>
                  </dl>
                  <p>This checks clip metadata only. Use Onion skin or Difference to inspect positional and optical alignment.</p>
                </div>
              </div>

              <aside className="inspector">
                <div className="inspector-section">
                  <span className="step-number">03</span>
                  <p className="kicker">Direct the shift</p>
                  <h2>Transition controls</h2>
                </div>

                <div className="style-version-card">
                  <div>
                    <strong>Current style layer</strong>
                    <span>Preserve this result and open a new shot from the same validated source.</span>
                  </div>
                  <button
                    type="button"
                    disabled={Boolean(busy) || operationActive}
                    onClick={createStyleVersion}
                  >Create another style version</button>
                </div>

                <fieldset className="control-group">
                  <legend>Transition preset</legend>
                  <div className="segmented">
                    <button
                      className={transition.effect === "brush-shift" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.effect === "brush-shift"}
                      onClick={() => setTransition((value) => ({ ...value, effect: "brush-shift" }))}
                    >Brush Shift</button>
                    <button
                      className={transition.effect === "panel-break" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.effect === "panel-break"}
                      onClick={enablePanelBreak}
                    >Panel Break</button>
                  </div>
                  <p className="control-help">
                    {transition.effect === "panel-break"
                      ? "Freezes the impact beat, snaps it into three bordered panels, then resumes the transition."
                      : "Reveals the alternate layer with a directional dry-brush edge."}
                  </p>
                </fieldset>

                <fieldset className="control-group">
                  <legend>State direction</legend>
                  <div className="segmented">
                    <button
                      className={transition.direction === "action-to-ink" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.direction === "action-to-ink"}
                      onClick={() => setTransition((value) => ({ ...value, direction: "action-to-ink" }))}
                    >Action → Ink</button>
                    <button
                      className={transition.direction === "ink-to-action" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.direction === "ink-to-action"}
                      onClick={() => setTransition((value) => ({ ...value, direction: "ink-to-action" }))}
                    >Ink → Action</button>
                  </div>
                </fieldset>

                <fieldset className="control-group">
                  <legend>Reveal direction</legend>
                  <div className="segmented">
                    <button
                      className={transition.wipeDirection === "left-to-right" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.wipeDirection === "left-to-right"}
                      onClick={() => setTransition((value) => ({ ...value, wipeDirection: "left-to-right" }))}
                    >Left → Right</button>
                    <button
                      className={transition.wipeDirection === "right-to-left" ? "active" : ""}
                      type="button"
                      aria-pressed={transition.wipeDirection === "right-to-left"}
                      onClick={() => setTransition((value) => ({ ...value, wipeDirection: "right-to-left" }))}
                    >Right → Left</button>
                  </div>
                </fieldset>

                <label className="range-control">
                  <span><strong>Begins</strong><output>{formatTime(transition.startSeconds)} · {formatFrame(transition.startSeconds)}</output></span>
                  <input
                    type="range"
                    min="0"
                    max={Math.max(0, secondsForFrame(finalFrame - minimumTransitionGapFrames))}
                    step={1 / OUTPUT_FPS}
                    value={transition.startSeconds}
                    aria-label="Transition start time"
                    aria-valuetext={`${formatTime(transition.startSeconds)}, frame ${frameForSeconds(transition.startSeconds)}`}
                    onChange={(event) => updateStart(Number(event.target.value))}
                  />
                </label>

                <div className="frame-control" role="group" aria-labelledby="start-frame-label">
                  <span id="start-frame-label">Start frame</span>
                  <div>
                    <button type="button" aria-label="Move start one frame earlier" onClick={() => updateStartFrame(startFrame - 1)}>−1</button>
                    <input
                      type="number"
                      min="0"
                      max={Math.max(0, endFrame - minimumTransitionGapFrames)}
                      step="1"
                      value={startFrame}
                      aria-label="Transition start frame"
                      onChange={(event) => updateStartFrame(event.currentTarget.valueAsNumber)}
                    />
                    <button type="button" aria-label="Move start one frame later" onClick={() => updateStartFrame(startFrame + 1)}>+1</button>
                  </div>
                  <button className="set-playhead" type="button" onClick={() => updateStart(currentTime)}>Set start at playhead</button>
                </div>

                <label className="range-control">
                  <span><strong>Completes</strong><output>{formatTime(transition.endSeconds)} · {formatFrame(transition.endSeconds)}</output></span>
                  <input
                    type="range"
                    min={secondsForFrame(minimumTransitionGapFrames)}
                    max={lastFrameTime}
                    step={1 / OUTPUT_FPS}
                    value={transition.endSeconds}
                    aria-label="Transition end time"
                    aria-valuetext={`${formatTime(transition.endSeconds)}, frame ${frameForSeconds(transition.endSeconds)}`}
                    onChange={(event) => updateEnd(Number(event.target.value))}
                  />
                </label>

                <div className="frame-control" role="group" aria-labelledby="end-frame-label">
                  <span id="end-frame-label">End frame</span>
                  <div>
                    <button type="button" aria-label="Move end one frame earlier" onClick={() => updateEndFrame(endFrame - 1)}>−1</button>
                    <input
                      type="number"
                      min={Math.min(finalFrame, startFrame + minimumTransitionGapFrames)}
                      max={finalFrame}
                      step="1"
                      value={endFrame}
                      aria-label="Transition end frame"
                      onChange={(event) => updateEndFrame(event.currentTarget.valueAsNumber)}
                    />
                    <button type="button" aria-label="Move end one frame later" onClick={() => updateEndFrame(endFrame + 1)}>+1</button>
                  </div>
                  <button className="set-playhead" type="button" onClick={() => updateEnd(currentTime)}>Set end at playhead</button>
                </div>

                {transition.effect === "panel-break" && (
                  <label className="range-control panel-hold-control">
                    <span><strong>Panel hold</strong><output>{transition.panelHoldFrames} frames · {(transition.panelHoldFrames / OUTPUT_FPS).toFixed(2)} s</output></span>
                    <input
                      type="range"
                      min="8"
                      max="12"
                      step="1"
                      value={transition.panelHoldFrames}
                      aria-label="Panel hold duration"
                      aria-valuetext={`${transition.panelHoldFrames} frames`}
                      onChange={(event) => updatePanelHoldFrames(Number(event.target.value))}
                    />
                  </label>
                )}

                {transition.effect === "brush-shift" && <label className="range-control">
                  <span><strong>Brush edge</strong><output>{Math.round(transition.feather * 100)}%</output></span>
                  <input
                    type="range"
                    min="0.01"
                    max="0.35"
                    step="0.01"
                    value={transition.feather}
                    aria-label="Brush edge width"
                    aria-valuetext={`${Math.round(transition.feather * 100)} percent`}
                    onChange={(event) =>
                      setTransition((value) => ({ ...value, feather: Number(event.target.value) }))}
                  />
                </label>}

                <button
                  className="button secondary preview-button"
                  type="button"
                  disabled={Boolean(busy)}
                  onClick={() => void previewTransition()}
                >Play transition from 0.6s before</button>

                <button
                  className="button primary render-button"
                  type="button"
                  disabled={Boolean(busy) || operationActive}
                  onClick={() => run("Rendering transition", () =>
                    api<{ job: PublicJob }>(`/api/jobs/${job.id}/render`, {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(transition),
                    }))}
                >
                  {busy === "Rendering transition"
                    ? "Rendering MP4…"
                    : job.render
                      ? renderIsStale ? "Update rendered MP4" : "Render another version"
                      : "Render transition"}
                  <ArrowIcon />
                </button>

                <a className="provenance-link" href={job.provenanceUrl}>Download provenance JSON</a>
              </aside>

              {job.render && (
                <div className={`render-result editor-result ${renderIsStale ? "stale" : ""}`}>
                  <div>
                    <p className="kicker">{renderIsStale ? "Previous export" : "Rendered export"}</p>
                    <h3>{renderIsStale ? "Controls changed — render again to update" : "Transition ready for the edit"}</h3>
                  </div>
                  <video src={job.render.url} controls playsInline aria-label="Rendered transition export" />
                  <div className="result-actions">
                    <a className="button primary" href={job.render.url} download="inkbridge-transition.mp4">
                      {renderIsStale ? "Download previous MP4" : "Download MP4"}
                    </a>
                    <a className="button secondary" href={job.provenanceUrl}>Download provenance JSON</a>
                  </div>
                </div>
              )}

              <details className="editor-disclosure comparison-disclosure">
                <summary>Compare source and styled layers</summary>
                <div className="comparison-grid">
                  <figure>
                    <video src={job.source.url} muted playsInline controls aria-label="Original action comparison video" />
                    <figcaption>Original action</figcaption>
                  </figure>
                  <figure>
                    <video src={job.styled.url} muted playsInline controls aria-label="Styled ink comparison video" />
                    <figcaption>{job.mode === "fal" ? "fal-generated ink" : "Local ink simulation"}</figcaption>
                  </figure>
                </div>
              </details>

              <details className="editor-disclosure evidence-disclosure" open>
                <summary>Judge evidence and event timeline</summary>
                <div className="evidence-card">
                  <p className="kicker">Reproducible recipe</p>
                  <div><span>Preset</span><strong>{transition.effect === "panel-break" ? `Panel Break · ${transition.panelHoldFrames} frame hold` : "Brush Shift"}</strong></div>
                  <div><span>Frames</span><strong>{formatFrame(transition.startSeconds)}–{formatFrame(transition.endSeconds)}</strong></div>
                  <div><span>Output</span><strong>{config?.output.width ?? 1280}×{config?.output.height ?? 720} · {config?.output.fps ?? OUTPUT_FPS} fps</strong></div>
                  <div><span>Renderer</span><code>{config?.output.rendererVersion ?? "loading"}</code></div>
                  <div><span>Source SHA</span><code>{job.source.sha256.slice(0, 12)}…</code></div>
                  <div><span>Styled SHA</span><code>{job.styled.sha256.slice(0, 12)}…</code></div>
                  <div><span>Render SHA</span><code>{job.render ? `${job.render.sha256.slice(0, 12)}…` : "pending"}</code></div>
                </div>

                {job.fal && (
                  <div className="fal-record">
                    <div><span>fal status</span><strong>{job.fal.queueStatus}</strong></div>
                    <div><span>Request ID</span><code>{job.fal.requestId}</code></div>
                    <div><span>Seed</span><strong>{String(job.fal.seed ?? job.fal.input.seed ?? "pending")}</strong></div>
                    <div><span>Estimate</span><strong>US${job.fal.estimatedCostUsd?.toFixed(2) ?? "—"}</strong></div>
                    <div><span>Captured logs</span><strong>{job.fal.logCount}</strong></div>
                  </div>
                )}

                <div className="event-timeline">
                  <h3>Lifecycle events</h3>
                  {lifecycleEvents.length > 0 ? (
                    <ol>
                      {lifecycleEvents.map((event, index) => (
                        <li key={`${event.at}-${event.stage}-${index}`}>
                          <time dateTime={event.at}>{formatEventTime(event.at)}</time>
                          <div><strong>{event.stage}</strong><span>{event.message}</span></div>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>No lifecycle events were recorded for this legacy local shot.</p>
                  )}
                </div>
              </details>
            </div>
          )}
        </section>
      )}

      <dialog
        className="fal-key-dialog"
        ref={falKeyDialog}
        aria-labelledby="fal-key-title"
        aria-describedby="fal-key-description"
        onCancel={(event) => {
          if (falKeyBusy) event.preventDefault();
        }}
        onClose={clearFalKeyForm}
      >
        <form ref={falKeyForm} method="dialog" onSubmit={saveFalKey}>
          <div className="dialog-heading">
            <div>
              <p className="kicker">Local credential</p>
              <h2 id="fal-key-title">Connect fal</h2>
            </div>
            <button
              className="dialog-close"
              type="button"
              aria-label="Close fal key settings"
              disabled={falKeyBusy}
              onClick={closeFalKeyDialog}
            >×</button>
          </div>

          <p id="fal-key-description" className="dialog-intro">
            Create an API-scoped key in the {" "}
            <a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">fal dashboard</a>,
            then paste its <code>key_id:key_secret</code> value here.
          </p>

          <div className={`key-current-state ${falState}`}>
            <span className="fal-key-dot" aria-hidden="true" />
            <div>
              <strong>{falKeyStatusLabel(config)}</strong>
              <small>{falKeySourceLabel(config)}</small>
            </div>
          </div>

          {config?.falKeyVerification === "rejected" && (
            <p className="key-warning" role="status">Replace this key before sending another fal request.</p>
          )}

          <label className="key-input-label" htmlFor="fal-key-value">
            {config?.falConfigured ? "Replacement fal key" : "fal key"}
          </label>
          <div className="key-input-row">
            <input
              id="fal-key-value"
              ref={falKeyInput}
              name="fal-key"
              type={showFalKey ? "text" : "password"}
              autoComplete="new-password"
              autoCapitalize="none"
              spellCheck={false}
              required
              disabled={falKeyChangesLocked}
            />
            <button
              type="button"
              aria-pressed={showFalKey}
              disabled={falKeyChangesLocked}
              onClick={() => setShowFalKey((visible) => !visible)}
            >{showFalKey ? "Hide" : "Show"}</button>
          </div>

          <fieldset className="key-storage-options" disabled={falKeyChangesLocked}>
            <legend>Storage</legend>
            <label>
              <input
                type="radio"
                name="fal-key-persistence"
                value="session"
                defaultChecked
              />
              <span><strong>Local server session</strong><small>Recommended. Cleared when this server stops.</small></span>
            </label>
            <label>
              <input type="radio" name="fal-key-persistence" value="local-file" />
              <span><strong>Save in .env.local</strong><small>Plain text on this Mac; gitignored and restricted to your user account.</small></span>
            </label>
          </fieldset>

          <p className="key-safety-note">
            Sent once to this local server. It is not stored in browser storage, shot records,
            logs or provenance. A loaded key is only marked accepted after fal accepts a request.
          </p>

          {(falKeyChangesLocked || falKeyRemovalLocked) && (
            <p className="key-warning">
              {falKeyChangesLocked
                ? "Key changes are locked while a fal job is active."
                : "Removal is locked, but you may replace the rejected key to recover polling."}
            </p>
          )}
          {config?.falKeySource === "environment" && (
            <p className="key-environment-note">
              This key was set outside the interface. Remove it from the server environment.
            </p>
          )}
          {config?.falKeySource === "session" && (
            <p className="key-environment-note">
              Removing a session key may reveal a key already saved in <code>.env.local</code>.
            </p>
          )}
          {falKeyError && <p className="key-form-error" role="alert">{falKeyError}</p>}

          <div className="dialog-actions">
            {config?.falConfigured && config.falKeySource !== "environment" && (
              <button
                className="button key-remove"
                type="button"
                disabled={falKeyRemovalLocked}
                onClick={removeFalKey}
              >{config.falKeySource === "session" ? "Forget session key" : "Remove saved key"}</button>
            )}
            <button
              className="button primary"
              type="submit"
              disabled={falKeyChangesLocked}
            >
              {falKeyBusy ? "Saving…" : config?.falConfigured ? "Replace key" : "Connect fal"}
            </button>
          </div>
        </form>
      </dialog>

      <footer>
        <span>INKBRIDGE prototype</span>
        <span>Local processing · No uploads unless fal is explicitly selected</span>
      </footer>
    </main>
  );
}
