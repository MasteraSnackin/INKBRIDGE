import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { envFileContainsFalKey, rewriteFalKeyEnv } from "@/lib/fal-key-format";

async function readOptionalFile(filePath: string): Promise<string> {
  try {
    return await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

export async function falKeyExistsInEnvFile(filePath: string): Promise<boolean> {
  return envFileContainsFalKey(await readOptionalFile(filePath));
}

export async function writeFalKeyEnvFile(
  filePath: string,
  credential?: string,
): Promise<void> {
  const nextContent = rewriteFalKeyEnv(await readOptionalFile(filePath), credential);
  if (!nextContent) {
    await rm(filePath, { force: true });
    return;
  }
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, nextContent, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, filePath);
  } finally {
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}
