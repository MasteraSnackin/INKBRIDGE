import { spawn } from "node:child_process";
import { FFMPEG_PATH, OUTPUT_FPS, OUTPUT_HEIGHT, OUTPUT_WIDTH } from "@/lib/config";
import type { TransitionSpec } from "@/lib/types";

async function runFfmpeg(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(FFMPEG_PATH, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-24_000);
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || `ffmpeg exited with code ${code}`));
    });
  });
}

export async function createDemoSource(outputPath: string): Promise<void> {
  const background = [
    "[0:v]drawbox=x=0:y=430:w=iw:h=290:color=0x080b0e:t=fill",
    "drawgrid=width=160:height=90:thickness=2:color=0x41505c@0.28",
    "drawbox=x=90:y=570:w=145:h=8:color=0xd6bd55:t=fill",
    "drawbox=x=410:y=570:w=145:h=8:color=0xd6bd55:t=fill",
    "drawbox=x=730:y=570:w=145:h=8:color=0xd6bd55:t=fill",
    "drawbox=x=1050:y=570:w=145:h=8:color=0xd6bd55:t=fill[bg]",
  ].join(",");
  const car = [
    "color=c=0xff00ff:s=310x150:r=25:d=6",
    "drawbox=x=0:y=50:w=310:h=88:color=0xf1f0e8:t=fill",
    "drawbox=x=78:y=2:w=164:h=52:color=0xe8e8e2:t=fill",
    "drawbox=x=0:y=104:w=310:h=34:color=0x101214:t=fill",
    "drawbox=x=44:y=122:w=50:h=28:color=0x050607:t=fill",
    "drawbox=x=218:y=122:w=50:h=28:color=0x050607:t=fill",
    "drawbox=x=98:y=14:w=62:h=35:color=0x18232c:t=fill",
    "drawbox=x=168:y=14:w=62:h=35:color=0x18232c:t=fill",
    "colorkey=color=0xff00ff:similarity=0.01:blend=0,format=rgba[car]",
  ].join(",");
  const video = `${background};${car};[bg][car]overlay=x='-330+265*t':y=350:shortest=1,format=yuv420p[outv]`;

  await runFfmpeg([
    "-hide_banner",
    "-y",
    "-f",
    "lavfi",
    "-i",
    `color=c=0x16202a:s=${OUTPUT_WIDTH}x${OUTPUT_HEIGHT}:r=${OUTPUT_FPS}:d=6`,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=92:sample_rate=48000:duration=6",
    "-filter_complex",
    `${video};[1:a]volume=0.055,afade=t=in:st=0:d=0.35,afade=t=out:st=5.4:d=0.6[outa]`,
    "-map",
    "[outv]",
    "-map",
    "[outa]",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "19",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    outputPath,
  ]);
}

export async function simulateInkStyle(
  sourcePath: string,
  outputPath: string,
): Promise<void> {
  const filter = [
    `[0:v]scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:flags=lanczos,setsar=1,fps=${OUTPUT_FPS},split=2[base][edge]`,
    "[base]hue=s=0,eq=contrast=1.38:brightness=0.035:gamma=0.92,unsharp=5:5:0.7[gray]",
    "[edge]edgedetect=low=0.055:high=0.19,negate,hue=s=0,eq=contrast=1.7:brightness=0.03[lines]",
    "[gray][lines]blend=all_mode=multiply:all_opacity=0.62,format=gray,format=yuv420p[outv]",
  ].join(";");

  await runFfmpeg([
    "-hide_banner",
    "-y",
    "-i",
    sourcePath,
    "-filter_complex",
    filter,
    "-map",
    "[outv]",
    "-map",
    "0:a?",
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    "20",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-b:a",
    "160k",
    "-movflags",
    "+faststart",
    outputPath,
  ]);
}

interface RenderTransitionOptions {
  actionPath: string;
  inkPath: string;
  outputPath: string;
  duration: number;
  sourceHasAudio: boolean;
  transition: TransitionSpec;
}

interface TransitionFilterGraphOptions {
  duration: number;
  sourceHasAudio: boolean;
  transition: TransitionSpec;
}

export interface TransitionFilterGraph {
  filter: string;
  totalFrames: number;
  totalSamples: number;
}

export function buildTransitionFilterGraph({
  duration,
  sourceHasAudio,
  transition,
}: TransitionFilterGraphOptions): TransitionFilterGraph {
  const fps = OUTPUT_FPS;
  const totalFrames = Math.max(1, Math.floor(duration * fps));
  const totalSamples = Math.ceil((totalFrames * 48_000) / fps);
  const startFrame = Math.max(0, Math.round(transition.startSeconds * fps));
  const endFrame = Math.min(
    totalFrames - 1,
    Math.max(startFrame + 1, Math.round(transition.endSeconds * fps)),
  );
  const freezeEndFrame = Math.min(
    endFrame,
    startFrame + transition.panelHoldFrames - 1,
  );
  const maskStartFrame = transition.effect === "panel-break"
    ? Math.min(endFrame - 1, freezeEndFrame + 1)
    : startFrame;
  const xPosition = transition.wipeDirection === "left-to-right" ? "X/W" : "1-X/W";
  const feather = transition.feather.toFixed(4);
  const featherHalf = (transition.feather / 2).toFixed(4);
  const first = transition.direction === "action-to-ink" ? "action" : "ink";
  const second = transition.direction === "action-to-ink" ? "ink" : "action";

  const videoNormalise = (input: number, label: string) =>
    [
      `[${input}:v]setpts=PTS-STARTPTS`,
      `fps=${fps}`,
      `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:flags=lanczos`,
      "setsar=1",
      "format=yuv420p",
      `tpad=stop_mode=clone:stop=${totalFrames}`,
      `trim=end_frame=${totalFrames}`,
      "settb=AVTB",
      `setpts=N/(${fps}*TB)[${label}_normalised]`,
    ].join(",");

  const videoLayers = [videoNormalise(0, "action"), videoNormalise(1, "ink")];
  if (transition.effect === "panel-break") {
    videoLayers.push(
      "[action_normalised]split=2[action_motion][action_replacement]",
      `[action_motion][action_replacement]freezeframes=first=${startFrame}:last=${freezeEndFrame}:replace=${startFrame}[action]`,
      "[ink_normalised]split=2[ink_motion][ink_replacement]",
      `[ink_motion][ink_replacement]freezeframes=first=${startFrame}:last=${freezeEndFrame}:replace=${startFrame}[ink]`,
    );
  } else {
    videoLayers.push(
      "[action_normalised]null[action]",
      "[ink_normalised]null[ink]",
    );
  }

  const maskExpression = [
    `if(lte(N,${maskStartFrame}),0,`,
    `if(gte(N,${endFrame}),255,`,
    "255*clip((",
    `(N-${maskStartFrame})/(${endFrame}-${maskStartFrame})`,
    `-(${xPosition}`,
    "+0.048*sin((Y/H)*37+0.7)",
    "+0.022*sin((Y/H)*113+1.9)",
    "+0.012*sin((Y/H)*251+0.2))",
    `+${featherHalf})/${feather},0,1)))`,
  ].join("");

  const audio = sourceHasAudio
    ? [
        "[0:a]asetpts=PTS-STARTPTS",
        "aresample=48000:async=1:first_pts=0",
        "aformat=sample_rates=48000:channel_layouts=stereo",
        `apad=whole_len=${totalSamples}`,
        `atrim=end_sample=${totalSamples}`,
        "asetpts=N/SR/TB[outa]",
      ].join(",")
    : [
        "anullsrc=r=48000:cl=stereo",
        `atrim=end_sample=${totalSamples}`,
        "asetpts=N/SR/TB[outa]",
      ].join(",");

  const merged = `[${first}][${second}][mask]maskedmerge,format=yuv420p[merged]`;
  const outputVideo =
    transition.effect === "panel-break"
      ? [
          `[merged]drawbox=x=iw*0.34-7:y=0:w=14:h=ih:color=black:t=fill:enable='between(n,${startFrame},${freezeEndFrame})'`,
          `drawbox=x=iw*0.68-7:y=0:w=14:h=ih:color=black:t=fill:enable='between(n,${startFrame},${freezeEndFrame})'`,
          `drawbox=x=0:y=0:w=iw:h=ih:color=black:t=14:enable='between(n,${startFrame},${freezeEndFrame})'`,
          "format=yuv420p[outv]",
        ].join(",")
      : "[merged]null[outv]";

  const filter = [
    ...videoLayers,
    [
      `color=c=black:s=320x180:r=${fps}`,
      "format=gray",
      `trim=end_frame=${totalFrames}`,
      `geq=lum='${maskExpression}'`,
      `scale=${OUTPUT_WIDTH}:${OUTPUT_HEIGHT}:flags=bicubic`,
      "settb=AVTB",
      `setpts=N/(${fps}*TB)[mask]`,
    ].join(","),
    merged,
    outputVideo,
    audio,
  ].join(";");

  return { filter, totalFrames, totalSamples };
}

export async function renderTransition({
  actionPath,
  inkPath,
  outputPath,
  duration,
  sourceHasAudio,
  transition,
}: RenderTransitionOptions): Promise<void> {
  const { filter, totalFrames } = buildTransitionFilterGraph({
    duration,
    sourceHasAudio,
    transition,
  });

  await runFfmpeg([
    "-hide_banner",
    "-y",
    "-i",
    actionPath,
    "-i",
    inkPath,
    "-filter_complex",
    filter,
    "-map",
    "[outv]",
    "-map",
    "[outa]",
    "-c:v",
    "libx264",
    "-preset",
    "medium",
    "-crf",
    "18",
    "-pix_fmt",
    "yuv420p",
    "-fps_mode",
    "cfr",
    "-frames:v",
    String(totalFrames),
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-ar",
    "48000",
    "-movflags",
    "+faststart",
    outputPath,
  ]);
}
