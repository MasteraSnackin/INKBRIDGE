import "server-only";

import path from "node:path";
import { falKeyExistsInEnvFile, writeFalKeyEnvFile } from "@/lib/fal-key-file";
import { validateFalCredential } from "@/lib/fal-key-format";

export type FalCredentialSource = "session" | "local-file" | "environment" | "none";
export type FalCredentialVerification = "unverified" | "accepted" | "rejected";

export interface FalCredentialStatus {
  configured: boolean;
  source: FalCredentialSource;
  verification: FalCredentialVerification;
}

interface CredentialState {
  baselineCredential?: string;
  baselineSource?: "local-file" | "environment" | "none";
  runtimeSavedCredential?: string;
  overrideCredential?: string;
  overrideSource?: "session" | "local-file";
  suppressEnvironment: boolean;
  activeOperations: number;
  mutationActive: boolean;
  verification?: {
    credential: string;
    result: Exclude<FalCredentialVerification, "unverified">;
  };
  mutation: Promise<void>;
}

const stateHost = globalThis as typeof globalThis & {
  __inkbridgeFalCredentials?: CredentialState;
};

function credentialState(): CredentialState {
  stateHost.__inkbridgeFalCredentials ??= {
    baselineCredential: process.env.FAL_KEY?.trim() || undefined,
    suppressEnvironment: false,
    activeOperations: 0,
    mutationActive: false,
    mutation: Promise.resolve(),
  };
  const state = stateHost.__inkbridgeFalCredentials;
  state.activeOperations ??= 0;
  state.mutationActive ??= false;
  if (!("baselineCredential" in state)) {
    state.baselineCredential = process.env.FAL_KEY?.trim() || undefined;
  }
  return state;
}

function envFilePath(): string {
  return path.join(process.cwd(), ".env.local");
}

async function serialiseMutation<T>(action: () => Promise<T>): Promise<T> {
  const state = credentialState();
  const guardedAction = async () => {
    state.mutationActive = true;
    try {
      return await action();
    } finally {
      state.mutationActive = false;
    }
  };
  const result = state.mutation.then(guardedAction, guardedAction);
  state.mutation = result.then(() => undefined, () => undefined);
  return result;
}

async function ensureBaselineSource(): Promise<"local-file" | "environment" | "none"> {
  const state = credentialState();
  if (state.baselineSource) return state.baselineSource;
  if (!state.baselineCredential) {
    state.baselineSource = "none";
  } else {
    state.baselineSource = (await falKeyExistsInEnvFile(envFilePath()))
      ? "local-file"
      : "environment";
  }
  return state.baselineSource;
}

export function getFalCredentialSnapshot(): string | undefined {
  const state = credentialState();
  if (state.overrideCredential) return state.overrideCredential;
  if (state.runtimeSavedCredential) return state.runtimeSavedCredential;
  if (state.suppressEnvironment) return undefined;
  return state.baselineCredential;
}

export function hasFalCredential(): boolean {
  return Boolean(getFalCredentialSnapshot());
}

export async function getFalCredentialStatus(): Promise<FalCredentialStatus> {
  const state = credentialState();
  const credential = getFalCredentialSnapshot();
  if (!credential) return { configured: false, source: "none", verification: "unverified" };

  let source: FalCredentialSource;
  if (state.overrideSource) {
    source = state.overrideSource;
  } else if (state.runtimeSavedCredential) {
    source = "local-file";
  } else {
    source = await ensureBaselineSource();
  }

  return {
    configured: true,
    source,
    verification:
      state.verification?.credential === credential
        ? state.verification.result
        : "unverified",
  };
}

export async function setFalCredential(
  value: unknown,
  persistence: "session" | "local-file",
): Promise<FalCredentialStatus> {
  const credential = validateFalCredential(value);
  return serialiseMutation(async () => {
    const state = credentialState();
    if (state.activeOperations > 0) {
      throw new Error("Wait for the active fal request before changing the key");
    }
    if (persistence === "local-file") {
      await ensureBaselineSource();
      await writeFalKeyEnvFile(envFilePath(), credential);
      state.runtimeSavedCredential = credential;
    }
    state.overrideCredential = credential;
    state.overrideSource = persistence;
    state.verification = undefined;
    return getFalCredentialStatus();
  });
}

export async function clearFalCredential(): Promise<FalCredentialStatus> {
  return serialiseMutation(async () => {
    const state = credentialState();
    if (state.activeOperations > 0) {
      throw new Error("Wait for the active fal request before removing the key");
    }
    const currentSource = state.overrideSource === "session"
      ? "session"
      : state.overrideSource === "local-file" || state.runtimeSavedCredential
        ? "local-file"
        : await ensureBaselineSource();
    if (currentSource === "local-file") {
      await writeFalKeyEnvFile(envFilePath());
      state.runtimeSavedCredential = undefined;
      if (state.baselineSource === "local-file") {
        state.suppressEnvironment = true;
      }
    }
    state.overrideCredential = undefined;
    state.overrideSource = undefined;
    state.verification = undefined;
    return getFalCredentialStatus();
  });
}

export function hasActiveFalCredentialOperations(): boolean {
  const state = credentialState();
  return state.activeOperations > 0 || state.mutationActive;
}

export async function withFalCredentialOperation<T>(
  action: (credential: string) => Promise<T>,
): Promise<T> {
  const state = credentialState();
  if (state.mutationActive) throw new Error("fal key settings are being changed");
  const credential = getFalCredentialSnapshot();
  if (!credential) throw new Error("FAL_KEY is not configured");
  state.activeOperations += 1;
  try {
    return await action(credential);
  } finally {
    state.activeOperations -= 1;
  }
}

export function markFalCredentialVerification(
  credential: string,
  result: "accepted" | "rejected",
): void {
  const state = credentialState();
  if (getFalCredentialSnapshot() === credential) {
    state.verification = { credential, result };
  }
}

export function looksLikeFalAuthenticationError(error: unknown): boolean {
  const record = error as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    message?: unknown;
  };
  const status = Number(record?.status ?? record?.statusCode ?? record?.response?.status);
  if (status === 401 || status === 403) return true;
  const message = typeof record?.message === "string" ? record.message : "";
  return /\b(401|403|unauthori[sz]ed|invalid (?:api )?key|invalid credentials)\b/i.test(message);
}
