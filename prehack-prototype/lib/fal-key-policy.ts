export interface FalKeyPolicyStatus {
  configured: boolean;
  verification: "unverified" | "accepted" | "rejected";
}

export function falKeyReplacementIsLocked(
  activeCredentialOperation: boolean,
  activeFalJob: boolean,
  credential: FalKeyPolicyStatus,
): boolean {
  return (
    activeCredentialOperation ||
    (activeFalJob && credential.configured && credential.verification !== "rejected")
  );
}

export function falKeyRemovalIsLocked(
  activeCredentialOperation: boolean,
  activeFalJob: boolean,
): boolean {
  return activeCredentialOperation || activeFalJob;
}
