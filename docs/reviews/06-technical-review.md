# Technical Review

## Technical Risks Found

### P1: Live Provider Contract Is Unverified

The local code carefully models fal submission, polling, retention and cancellation, but those paths have not run against a real request. Provider schema, queue behaviour, result shape, retention and billing can therefore still diverge from the implementation.

### P2: Local Media Subprocesses Have No Execution Deadline

`prehack-prototype/lib/ffmpeg.ts` and the ffprobe path in `prehack-prototype/lib/media.ts` wait for child-process exit without a timeout. A pathological file, binary or filter invocation could retain a per-job lock and leave the UI waiting until the process is killed externally.

### P2: The Main Interface Component Is Too Broad

`prehack-prototype/components/InkbridgeStudio.tsx` is approximately 2,000 lines and owns data loading, provider polling, playback synchronisation, transition editing, credentials, recovery, rendering and most presentation. It is currently type-safe and working, but the breadth increases regression risk and makes isolated browser-state testing difficult.

### P2: Browser Behaviour Has No Automated Regression Layer

Unit and HTTP tests cover domain and server behaviour well, but restoration, accessible names, media synchronisation, dialog focus and responsive overflow rely on manual checks.

### P3: Filesystem Durability Is Local-Prototype Grade

Job JSON and generated files use temporary writes and atomic rename, and downloaded media is synchronised before rename. Job JSON itself is not explicitly synchronised to stable storage, there is no backup or migration path, and filesystem leases are not distributed.

## Priority Ranking

1. Controlled live provider verification before any provider-dependent demonstration.
2. Add FFmpeg and ffprobe deadlines with process termination and failed-job recovery.
3. Add a small browser regression suite for restoration, semantics and the local render journey.
4. Split the interface by stable responsibility only when further feature work begins.
5. Replace filesystem persistence only in a production or multi-user rebuild.

## Changes Made

- Extracted API error-message interpretation from the main interface into `prehack-prototype/lib/api-error-message.ts`.
- Added focused tests for the current string error response, a future structured response and malformed-response fallbacks.
- Increased the automated suite from 32 to 35 passing tests.
- Kept the extraction behaviour-preserving and avoided a broader interface refactor.

## Verification Evidence

- `npm test`: 35/35 passed.
- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm run build`: passed.
- `npm run http-smoke`: passed against an isolated production server.
- `npm audit --omit=dev`: zero reported production dependency vulnerabilities on 18 July 2026.
- Timed media smoke: both distinct six-second 1280×720/25 fps H.264/AAC transition renders completed in 3.42 seconds combined on this machine (`8.25 s` user CPU, `1.22 s` system CPU).
- Mobile layout measurement: viewport, document and body widths were all 390 px, with no horizontal overflow.

High-risk paths with existing focused tests include:

- Stale filesystem lease recovery.
- Ambiguous provider submission recovery.
- Provider poll pause and terminal-error classification.
- Cancellation remaining non-terminal until resolved.
- Credential replacement/removal locks.
- fal public-record redaction.
- Private-network and loopback rejection for generated media.
- DNS pinning callback forms.
- Host-rebinding and mutation-header rejection.
- Frame-grid, byte-range and transition validation.
- Both FFmpeg filter graphs and panel activity boundaries.

## Residual Risk

- Performance evidence covers short prototype inputs only; no worst-case 10-second upload benchmark or constrained-hardware profile was run.
- The React component rerenders on preview-time updates. This was not shown to cause visible jank in the short local workflow, so no speculative optimisation was applied.
- Local FFmpeg and ffprobe timeouts remain recommended rather than implemented in this pass because termination semantics need a focused cross-platform test.
- `safeError` is still broader than a production public-error boundary.
- No commit or CI history exists, so all verification evidence remains local.
