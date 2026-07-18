# INKBRIDGE — disposable pre-hack prototype

> **Not submission eligible.** This repository, its renders, generated clips and provenance records were created before the fal x Sequoia hackathon build window. None may be submitted or copied into the official entry. Recreate the application and every production asset from scratch after the stated 17 July 2026, 12:30 pm PT start.

INKBRIDGE tests a shot-level workflow for moving between synchronised live-action and AI-stylised footage at an exact point in time.

## Prototype capabilities

- Upload one 2–10 second MP4 or MOV and an optional ink reference image.
- Create a local monochrome simulation without an API key.
- Enter a fal key through a local-only credential manager, using server-process memory by default or an optional gitignored `.env.local` file.
- With `FAL_KEY`, prepare a submission to `fal-ai/wan/v2.7/edit-video` through fal's asynchronous queue.
- Preview original and styled footage in sync, with onion-skin and difference alignment views.
- Set Action → Ink or Ink → Action on the canonical 25 fps frame grid using exact frame, ±1-frame and playhead controls.
- Jump directly to 0.6 seconds before the transition for rapid timing review.
- Render either a deterministic **Brush Shift** or **Panel Break** composite with local FFmpeg. Panel Break freezes both layers on the selected frame for 8–12 frames, adds three-panel borders, then starts the reveal; the interval must leave at least five reveal frames after the hold.
- Preserve a finished result and create another style version from the same validated source, so a local simulation can later be compared with a fal-generated version without overwriting it.
- See when an existing export is stale after changing controls.
- Download the MP4 and a redacted provenance JSON record containing hashes, frame numbers and the render recipe.
- Delete a shot and all of its local files explicitly.

Before a real fal request, the interface shows the locked model recipe, a reproducibility seed and an estimated cost, then requires explicit spend acknowledgement. The estimate uses the published WAN 2.7 edit-video price of US$0.10 per second checked on 18 July 2026; fal determines final billing, so check the [current model page](https://fal.ai/models/fal-ai/wan/v2.7/edit-video) before spending credits.

The local simulation is deliberately labelled as non-AI. It exists so the transition interaction can be tested without spending credits.

### Verification boundary

The local simulation, both FFmpeg transition presets, metadata probing, media range responses and invalid-render recovery have been tested. The current fal model page, input schema and US$0.10-per-second price were checked on 18 July 2026. The live fal submit → poll → result → download path and cancellation have **not** been executed because no real key, credits or rights-cleared source were supplied. Runtime acceptance, billing outcome and cancellation behaviour therefore remain unknown until a controlled real request is made.

`npm run verify` runs unit checks, TypeScript, lint, a real local FFmpeg/ffprobe smoke render, a production build and an isolated production-server HTTP exercise covering security guards, non-destructive style duplication, both render presets, media ranges and provenance. It does not contact fal and is not an end-to-end provider test.

## Run locally

Requirements: Node 22.15 or newer, FFmpeg and ffprobe.

```bash
npm install
cp .env.example .env.local
npm run dev
```

Open <http://localhost:3000>.

To enable fal, select **Connect** in the top bar and paste the `key_id:key_secret` value from the [fal key dashboard](https://fal.ai/dashboard/keys). Use an API-scoped key with only the access needed for this prototype.

The recommended option keeps the key in the local Next.js server process memory until that process stops; every tab using that process shares it. The optional **Save in .env.local** choice stores it as plain text in the gitignored `.env.local` file with user-only file permissions. You can also set `FAL_KEY` outside the interface before starting the server; externally supplied environment keys must be removed outside the interface.

The key is sent once over the loopback connection and is never returned to the browser, browser storage, shot records, logs or provenance. **Key loaded** means its format was accepted locally; it changes to **Accepted by fal** only after fal accepts a real request. The prototype does not send a separate validation request that could consume credits.

### Paid-request recovery

The request ID and status history are retained in `.inkbridge-data/` so a refresh can resume an unresolved fal job. The interface checks approximately every 2.5 seconds. Four consecutive transient status, result or download failures pause automatic checks without discarding the paid request; use **Retry retained request status** after correcting connectivity. A rejected key also pauses checks until it is replaced, and key removal is locked while a remote request remains active.

fal returning `202 CANCELLATION_REQUESTED` is not treated as final: an in-progress model may still complete. INKBRIDGE retains the request and continues polling until it completes, fails, reports cancellation, or no longer exists after the cancellation request. A failed cancellation keeps the request active and may not prevent billing. See fal's [current queue cancellation contract](https://fal.ai/docs/documentation/model-apis/inference/queue) before relying on cancellation. There is also an unavoidable ambiguity if fal accepts a submission but the connection fails before its request ID is stored locally. That state is retained and the interface requires explicit confirmation that the fal dashboard was checked before it permits a retry.

## Prototype limits

- Local use only; there is no authentication or rate limiting. Loopback Host checks and the custom mutation header are defence-in-depth, not authentication; another local process can forge requests.
- The server binds explicitly to `127.0.0.1`; do not change that binding for this disposable prototype.
- 25 MB maximum source upload and 10 MB maximum reference image.
- 2–10 second source clips.
- One job at a time in the interface.
- 1280×720, 25 fps H.264 render.
- Uploaded input media and generated fal media request a seven-day expiry; their CDN URLs are publicly accessible to anyone who has the URL until expiry. fal currently retains request JSON inputs and outputs for 30 days by default; local files remain until explicitly deleted.
- Job data is stored as permission-restricted plaintext in `.inkbridge-data/`; `.env.local` is also plaintext. Delete both when testing is complete.
- The provenance JSON is prototype evidence only, not an official fal Session Log.

The prototype serialises paid and file-writing operations with a per-shot filesystem lock. Generated video and re-renders are validated in temporary files before atomically replacing the current derivative.

Do not reverse-proxy this prototype, expose it to a LAN or treat it as multi-user. A real deployment must add authentication, rate limiting and a tightly restricted fal proxy or server route.
