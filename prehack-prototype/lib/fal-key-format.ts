const FAL_KEY_LINE = /^\s*(?:export\s+)?FAL_KEY\s*=.*$/;
const SAFE_KEY_CHARACTERS = /^[A-Za-z0-9._:+/=-]+$/;

export function validateFalCredential(value: unknown): string {
  if (typeof value !== "string") throw new Error("Enter a fal key");
  if (/[\u0000\r\n]/.test(value) || /\s/.test(value)) {
    throw new Error("The fal key must not contain spaces or line breaks");
  }
  if (value.length < 16 || value.length > 512 || !SAFE_KEY_CHARACTERS.test(value)) {
    throw new Error("Enter the key_id:key_secret value supplied by fal");
  }
  const separator = value.indexOf(":");
  if (separator < 1 || separator === value.length - 1) {
    throw new Error("Enter the key_id:key_secret value supplied by fal");
  }
  return value;
}

export function envFileContainsFalKey(content: string): boolean {
  return content.split(/\r?\n/).some((line) => FAL_KEY_LINE.test(line));
}

export function rewriteFalKeyEnv(content: string, key?: string): string {
  const lines = content.split(/\r?\n/).filter((line) => !FAL_KEY_LINE.test(line));
  while (lines.at(-1) === "") lines.pop();
  if (key) lines.push(`FAL_KEY=${validateFalCredential(key)}`);
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}
