export const FAL_ENDPOINT = "fal-ai/wan/v2.7/edit-video" as const;

export type JobStatus =
  | "uploaded"
  | "simulating"
  | "submitting"
  | "queued"
  | "in_progress"
  | "cancelling"
  | "cancelled"
  | "styled"
  | "rendering"
  | "complete"
  | "failed";

export type TransitionDirection = "action-to-ink" | "ink-to-action";
export type WipeDirection = "left-to-right" | "right-to-left";
export type TransitionEffect = "brush-shift" | "panel-break";

export interface TransitionSpec {
  effect: TransitionEffect;
  direction: TransitionDirection;
  wipeDirection: WipeDirection;
  startSeconds: number;
  endSeconds: number;
  feather: number;
  panelHoldFrames: number;
}

export interface StoredMedia {
  fileName: string;
  originalName: string;
  mimeType: string;
  size: number;
  sha256: string;
  duration?: number;
  width?: number;
  height?: number;
  fps?: number;
  hasAudio?: boolean;
}

export interface FalLogEntry {
  timestamp?: string;
  message?: string;
  [key: string]: unknown;
}

export interface FalStatusEvent {
  checkedAt: string;
  status: string;
  queuePosition?: number;
  metrics?: unknown;
}

export interface FalRecord {
  endpoint: typeof FAL_ENDPOINT;
  requestId: string;
  submittedAt: string;
  input: Record<string, unknown>;
  queueStatus: string;
  logs: FalLogEntry[];
  statusHistory: FalStatusEvent[];
  result?: Record<string, unknown>;
  seed?: number;
  actualPrompt?: string | null;
  sourceFalUrl?: string;
  referenceFalUrl?: string;
  estimatedCostUsd?: number;
  pricePerSecondUsd?: number;
  pollFailures?: number;
  lastPollError?: string;
  lastCheckedAt?: string;
  completedAt?: string;
  cancellationRequestedAt?: string;
  cancelledAt?: string;
}

export interface JobEvent {
  at: string;
  stage: string;
  message: string;
}

export interface JobRecord {
  schemaVersion: "inkbridge-prototype-job-v1";
  id: string;
  createdAt: string;
  updatedAt: string;
  status: JobStatus;
  mode: "local-simulation" | "fal" | null;
  prompt: string;
  source: StoredMedia;
  reference?: StoredMedia;
  styled?: StoredMedia;
  render?: StoredMedia;
  transition: TransitionSpec;
  fal?: FalRecord;
  events?: JobEvent[];
  error?: string;
  submissionOutcomeUnknown?: boolean;
}

export interface PublicMedia extends Omit<StoredMedia, "fileName"> {
  url: string;
}

export type PublicFalRecord = Omit<
  FalRecord,
  "sourceFalUrl" | "referenceFalUrl" | "result" | "logs"
> & { logCount: number };

export interface PublicJob
  extends Omit<JobRecord, "source" | "reference" | "styled" | "render" | "fal"> {
  source: PublicMedia;
  reference?: PublicMedia;
  styled?: PublicMedia;
  render?: PublicMedia;
  fal?: PublicFalRecord;
  provenanceUrl: string;
}
