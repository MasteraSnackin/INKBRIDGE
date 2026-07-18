import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

export function installProjectAliasHook(): void {
  const projectRoot = process.cwd();
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "server-only") {
        return { url: "data:text/javascript,export%20{}", shortCircuit: true };
      }
      if (!specifier.startsWith("@/")) return nextResolve(specifier, context);

      const basePath = path.join(projectRoot, specifier.slice(2));
      const resolvedPath = existsSync(basePath) ? basePath : `${basePath}.ts`;
      return { url: pathToFileURL(resolvedPath).href, shortCircuit: true };
    },
  });
}
