import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const projectRoot = process.cwd();

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,export default undefined", shortCircuit: true };
    }
    if (!specifier.startsWith("@/")) return nextResolve(specifier, context);
    const target = path.join(projectRoot, `${specifier.slice(2)}.ts`);
    return { url: pathToFileURL(target).href, shortCircuit: true };
  },
});

const [{ createDemoSource, renderTransition, simulateInkStyle }, { probeVideo }] =
  await Promise.all([import("../lib/ffmpeg.ts"), import("../lib/media.ts")]);

const workspace = await mkdtemp(path.join(tmpdir(), "inkbridge-media-smoke-"));
const sourcePath = path.join(workspace, "source.mp4");
const styledPath = path.join(workspace, "styled.mp4");
const panelPath = path.join(workspace, "panel.mp4");
const brushPath = path.join(workspace, "brush.mp4");

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

try {
  await createDemoSource(sourcePath);
  await simulateInkStyle(sourcePath, styledPath);
  const [source, styled] = await Promise.all([probeVideo(sourcePath), probeVideo(styledPath)]);
  assert.equal(source.width, 1280);
  assert.equal(source.height, 720);
  assert.equal(source.fps, 25);
  assert.equal(source.hasAudio, true);
  assert.ok(Math.abs(styled.duration - source.duration) <= 1 / 25);

  await renderTransition({
    actionPath: sourcePath,
    inkPath: styledPath,
    outputPath: panelPath,
    duration: source.duration,
    sourceHasAudio: source.hasAudio,
    transition: {
      effect: "panel-break",
      direction: "action-to-ink",
      wipeDirection: "left-to-right",
      startSeconds: 2.12,
      endSeconds: 3.72,
      feather: 0.1,
      panelHoldFrames: 10,
    },
  });
  await renderTransition({
    actionPath: sourcePath,
    inkPath: styledPath,
    outputPath: brushPath,
    duration: source.duration,
    sourceHasAudio: source.hasAudio,
    transition: {
      effect: "brush-shift",
      direction: "ink-to-action",
      wipeDirection: "right-to-left",
      startSeconds: 2.12,
      endSeconds: 3.72,
      feather: 0.1,
      panelHoldFrames: 10,
    },
  });

  const [panel, brush, panelBytes, brushBytes] = await Promise.all([
    probeVideo(panelPath),
    probeVideo(brushPath),
    readFile(panelPath),
    readFile(brushPath),
  ]);
  for (const output of [panel, brush]) {
    assert.equal(output.width, 1280);
    assert.equal(output.height, 720);
    assert.equal(output.fps, 25);
    assert.equal(output.hasAudio, true);
    assert.ok(Math.abs(output.duration - 6) < 0.02);
  }
  assert.notEqual(sha256(panelBytes), sha256(brushBytes));
  console.log("Media smoke passed: both 6 s presets rendered as distinct 1280×720/25 fps H.264+AAC files.");
} finally {
  await rm(workspace, { recursive: true, force: true });
}
