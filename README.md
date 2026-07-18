# INKBRIDGE

A disposable local prototype for directing frame-accurate transitions between live-action and AI-stylised video.

> **Not submission eligible.** This workspace, its source code, generated media, renders and provenance records were created before the fal x Sequoia hackathon build window. They must not be copied into an official entry. Any competition submission must be recreated in a new repository from work started after 17 July 2026 at 12:30 pm PT.

## Description

INKBRIDGE explores a shot-level workflow in which a creator generates or simulates a motion-matched ink version of a source video, compares both layers, chooses an exact transition interval on a 25 fps frame grid, and renders a deterministic composite with FFmpeg.

The implementation is a local-only learning prototype in [`prehack-prototype/`](prehack-prototype/). It is designed to test the interaction, media pipeline, provider recovery behaviour and provenance format before any eligible implementation is built.

## Table of Contents

- [Features](#features)
- [Tech Stack](#tech-stack)
- [Architecture Overview](#architecture-overview)
- [Installation](#installation)
- [Usage](#usage)
- [Configuration](#configuration)
- [Demo](#demo)
- [API Reference](#api-reference)
- [Tests](#tests)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [Licence](#licence)
- [Contact and Support](#contact-and-support)

## Features

- Accepts one 2–10 second MP4 or MOV source and an optional ink reference image.
- Provides a built-in, no-key demonstration and a local non-AI monochrome simulation.
- Can submit an explicitly approved paid request to `fal-ai/wan/v2.7/edit-video` when a fal key is configured.
- Previews source and styled footage in synchronisation with transition, onion-skin and difference views.
- Places transition boundaries on a canonical 25 fps frame grid.
- Renders deterministic Brush Shift and Panel Break composites with FFmpeg.
- Detects when a completed export becomes stale after transition controls change.
- Preserves source, derivative and render hashes in a downloadable provenance record.
- Retains unresolved fal request identifiers and recovery state across browser refreshes.
- Supports non-destructive style duplication and explicit local shot deletion.

## Tech Stack

| Area | Technology |
| --- | --- |
| Application | Next.js 16.2.10 App Router |
| Interface | React 19.2.7 and TypeScript 5.9.3 |
| Video processing | FFmpeg and ffprobe |
| AI provider client | `@fal-ai/client` 1.10.1 |
| Persistence | Permission-restricted local files and JSON records |
| Tests | Node test runner, HTTP smoke tests and real FFmpeg smoke renders |
| Code quality | TypeScript and ESLint |

The supported runtime is Node.js 22.15.0 or newer.

## Architecture Overview

```mermaid
flowchart LR
  User[Local user] --> UI[Next.js and React interface]
  UI --> API[Next.js route handlers]
  API --> Jobs[(Local job files)]
  API --> Media[FFmpeg and ffprobe]
  API --> Fal[fal queue and storage]
  Media --> Jobs
  Fal --> API
```

The browser communicates only with local Next.js route handlers. Those handlers validate and serialise job changes, invoke local media tools, and contact fal only when the user explicitly starts a provider generation. Job metadata and media remain in a permission-restricted local data directory until explicitly deleted.

See [`ARCHITECTURE.md`](ARCHITECTURE.md) for system boundaries, data flows, reliability measures and security constraints.

## Installation

### Prerequisites

- Node.js 22.15.0 or newer.
- npm.
- FFmpeg and ffprobe available on `PATH`, or configured through environment variables.
- A fal API key and credits only if testing the live provider path.

### Set-up

```bash
cd prehack-prototype
npm install
cp .env.example .env.local
```

Keep `.env.local` private. It is excluded from Git but remains plaintext on the local machine.

## Usage

Start the development server:

```bash
cd prehack-prototype
npm run dev
```

Open <http://127.0.0.1:3000>.

For a no-cost local exercise:

1. Select **Try the no-key demonstration**.
2. Compare the source and simulated ink layers.
3. Choose Brush Shift or Panel Break and adjust the frame-locked transition interval.
4. Render the transition.
5. Download the MP4 and provenance JSON.

To use fal, select **Connect** in the interface and provide a `key_id:key_secret` credential. Review the displayed model recipe and estimated cost before explicitly approving a paid request. The estimate is not a billing guarantee; verify the current model price and queue contract before spending credits.

## Configuration

All variables are server-side. Do not expose the fal key with a `NEXT_PUBLIC_` prefix.

| Variable | Required | Purpose | Default |
| --- | --- | --- | --- |
| `FAL_KEY` | No | fal credential in `key_id:key_secret` form | Not configured |
| `FFMPEG_PATH` | No | Path to the FFmpeg executable | `ffmpeg` |
| `FFPROBE_PATH` | No | Path to the ffprobe executable | `ffprobe` |
| `INKBRIDGE_DATA_ROOT` | No | Local job and media storage directory | `.inkbridge-data` |

The interface can retain a fal key in server-process memory or, with explicit approval, write it to `.env.local` with user-only file permissions. A key supplied by the external process environment cannot be removed through the interface.

## Demo

The built-in demonstration creates a six-second source and a non-AI styled layer locally, so the transition workflow can be exercised without uploads, a fal key or provider cost.

There is no public deployment. The application intentionally binds to `127.0.0.1` and must not be exposed to a LAN or public network.

Screenshots: `<ADD SCREENSHOTS IF THIS PROTOTYPE NEEDS A VISUAL RECORD>`

## API Reference

The API is an internal local interface rather than a stable public contract.

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/api/config` | Read public runtime and fal-connection state |
| `POST`, `DELETE` | `/api/config/fal-key` | Load or persist a local fal credential, or remove it |
| `POST` | `/api/demo` | Create the built-in local demonstration |
| `GET`, `POST` | `/api/jobs` | List recent shots or create one from uploaded media |
| `GET`, `DELETE` | `/api/jobs/[id]` | Read a shot or delete its local files |
| `POST` | `/api/jobs/[id]/simulate` | Create the local non-AI style layer |
| `POST` | `/api/jobs/[id]/generate` | Submit a fal generation request |
| `POST` | `/api/jobs/[id]/status` | Check or explicitly retry provider status |
| `POST` | `/api/jobs/[id]/cancel` | Request fal cancellation |
| `POST` | `/api/jobs/[id]/render` | Render the selected transition |
| `POST` | `/api/jobs/[id]/duplicate` | Create another style version from the source |
| `GET` | `/api/jobs/[id]/provenance` | Download the redacted provenance record |
| `GET` | `/api/media/[id]/[name]` | Stream local media with byte-range support |

State-changing routes require a loopback request and the prototype's custom local UI header. These checks are defence-in-depth, not authentication.

## Tests

Run the full local verification pipeline:

```bash
cd prehack-prototype
npm run verify
```

This runs:

- 35 unit and reliability checks.
- TypeScript type checking.
- ESLint.
- Real local FFmpeg and ffprobe smoke renders for both transition presets.
- A production Next.js build.
- An isolated production-server HTTP exercise covering security guards, media ranges, duplication, rendering and provenance.

The local verification does not contact fal. The live submit, polling, result download and cancellation path remains unverified without a real key, credits and rights-cleared source media.

Individual commands are also available:

```bash
npm test
npm run typecheck
npm run lint
npm run media-smoke
npm run build
npm run http-smoke
```

## Roadmap

- Recreate the product from scratch in a clean, post-kick-off repository before considering a hackathon submission.
- Run a controlled live fal request with rights-cleared media and record the provider, billing and cancellation outcomes.
- Reconfirm the live fal schema, pricing and retention behaviour before any paid test.
- Add authentication, authorisation, rate limiting and a restricted provider proxy before any network deployment.
- Replace local plaintext job storage with an appropriate production data and object-storage design.
- Add deployment, browser and cross-platform media-tool verification for an eligible implementation.

## Contributing

This repository is a disposable learning workspace, not the official competition project. Do not contribute submission code or production assets here.

There is currently no formal contribution process. For prototype-only changes, keep the local-only security boundary intact, add proportionate tests, and run `npm run verify` before review.

## Licence

`<ADD LICENCE>`

No licence file is currently present. Until a licence is added, do not assume permission to copy, distribute or reuse this code.

## Contact and Support

`<ADD SUPPORT OR MAINTAINER CONTACT>`

For implementation details and known operational limits, see [`prehack-prototype/README.md`](prehack-prototype/README.md).
