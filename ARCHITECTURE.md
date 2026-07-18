# System Architecture: INKBRIDGE

## Overview

INKBRIDGE is a local full-stack Next.js prototype for creating a synchronised styled video layer, selecting an exact transition interval, and rendering a deterministic composite. The system supports a free local simulation and an optional paid fal generation path.

This architecture describes the disposable pre-hack implementation in `prehack-prototype/`. It is not a production design and is not submission eligible. Its principal purpose is to test workflow, media-processing and recovery decisions before an eligible system is recreated from scratch.

## Key Requirements

- Keep source and styled footage aligned closely enough for frame-level comparison.
- Express transition timing on a canonical 25 fps output grid.
- Produce reproducible 1280×720 H.264/AAC exports with local FFmpeg.
- Permit a no-key, no-cost workflow for interaction testing.
- Require explicit user acknowledgement before a paid fal submission.
- Retain enough provider state to recover unresolved paid requests after refresh or restart.
- Avoid exposing credentials, provider storage URLs and raw provider results to the browser.
- Keep the prototype local to one trusted user and one server process.
- Generate redacted provenance containing recipes, events and artifact hashes.

## High-Level Architecture

```mermaid
flowchart LR
  subgraph LocalMachine[Local machine]
    Browser[React browser interface]
    Server[Next.js route handlers]
    JobStore[(Job JSON and media files)]
    Tools[FFmpeg and ffprobe]
    Credentials[In-memory key or .env.local]
  end

  Browser -->|Local HTTP| Server
  Server --> JobStore
  Server --> Tools
  Tools --> JobStore
  Server --> Credentials
  Server -->|Explicit generation only| Fal[fal queue and storage]
  Fal --> Server
```

The browser is an untrusted presentation client relative to server-side files and credentials. Next.js route handlers form the application boundary: they validate requests, coordinate job state, invoke local media processes and, only after explicit approval, communicate with fal. There is no database, background worker or remote application deployment.

## Component Details

### Browser Interface

- **Responsibilities:** Upload media, manage the fal connection, display job state, compare aligned layers, edit transition controls, start renders and expose downloads.
- **Main technologies:** React 19, TypeScript and the Next.js App Router.
- **Data handled:** Public job records, media URLs, transition parameters and redacted provider status.
- **External dependencies:** Local Next.js API routes and browser video playback.
- **Failure modes:** A refresh can interrupt transient UI state, media playback can vary by browser, and the visual transition preview is approximate. The FFmpeg output remains authoritative.

The principal interface component is `components/InkbridgeStudio.tsx`. It works with public job representations and does not receive the fal credential, provider storage URLs, raw provider results or provider logs.

### Next.js API Layer

- **Responsibilities:** Enforce the local request boundary, validate inputs and state transitions, serialise mutations, return sanitised records and map errors to HTTP responses.
- **Main technologies:** Next.js route handlers running in Node.js.
- **Data handled:** Upload bodies, transition specifications, job records, credentials and provider responses.
- **External dependencies:** Local filesystem, FFmpeg, ffprobe and fal.
- **Failure modes:** Process termination can interrupt work; filesystem permissions or unavailable binaries can prevent operations; an interrupted network request can leave provider outcome uncertain.

Routes are grouped under `app/api/`. Media delivery is separated from job mutations and supports HTTP byte ranges for browser playback.

### Job Store

- **Responsibilities:** Persist jobs, media metadata, event history, provider request state and artifact files.
- **Main technologies:** Local filesystem and JSON.
- **Data owned:** One directory per UUID job beneath `.inkbridge-data/jobs/` by default.
- **External dependencies:** Local disk and filesystem permission semantics.
- **Failure modes:** Plaintext exposure to other sufficiently privileged local processes, disk exhaustion, manual file corruption and loss if the directory is removed.

Job records are written through a temporary file followed by an atomic rename. Paid and file-writing operations use a per-job filesystem lease with a heartbeat and stale-lock recovery. This protects one local server process from overlapping shot mutations; it is not a distributed lock.

### Media Pipeline

- **Responsibilities:** Inspect uploads, generate the local monochrome simulation, validate provider output and render the final transition.
- **Main technologies:** FFmpeg and ffprobe invoked as local processes.
- **Data transformed:** Source video, optional reference image, styled video and rendered MP4.
- **External dependencies:** Compatible FFmpeg and ffprobe binaries.
- **Failure modes:** Unsupported or malformed media, unavailable codecs, process failures, invalid output and platform-specific filter differences.

All final renders use the canonical output specification: 1280×720, 25 fps, H.264 video and AAC audio. Generated video and re-renders are produced in temporary files, probed and validated before replacing the current derivative.

### fal Integration

- **Responsibilities:** Upload source assets, submit generation, poll queue status, retain results, request cancellation and classify provider failures.
- **Main technologies:** `@fal-ai/client` and `fal-ai/wan/v2.7/edit-video`.
- **Data handled:** Credential, prompt, source and reference uploads, request identifier, queue status, provider logs and result metadata.
- **External dependencies:** fal authentication, storage, queue, model availability, network connectivity and account credits.
- **Failure modes:** Authentication rejection, throttling, network interruption, model failure, result download failure, ambiguous submission outcome and incomplete cancellation.

Uploaded input media and generated media request a seven-day expiry, and their CDN URLs are publicly accessible to anyone who has the URL until expiry. fal currently retains request JSON inputs and outputs for 30 days by default. The provider controls actual service behaviour and billing. A cancellation acknowledgement is not treated as final because an in-progress generation can still complete.

### Credential Manager

- **Responsibilities:** Validate key format, retain the active key, track whether fal accepted or rejected it, and prevent unsafe replacement during an active provider request.
- **Main technologies:** Server-process memory and optional `.env.local` file storage.
- **Data owned:** The `key_id:key_secret` credential and its local verification state.
- **External dependencies:** Local file permissions when persistence is selected.
- **Failure modes:** Process-memory keys disappear on restart; file-backed keys remain plaintext; environment-supplied keys cannot be removed by the application.

The credential is sent once to the local server and is never returned to browser storage, public job records, logs or provenance.

### Provenance Builder

- **Responsibilities:** Produce a redacted JSON record of execution events, transition recipe, renderer version, generation recipe and artifact hashes.
- **Main technologies:** Server-side TypeScript and SHA-256 metadata.
- **Data transformed:** Internal job records into a downloadable public record.
- **External dependencies:** Stored job and media metadata.
- **Failure modes:** The record proves only what the prototype retained locally; it is not an official fal Session Log or independent attestation.

## Data Flow

### Local Simulation and Render

```mermaid
sequenceDiagram
  participant U as User
  participant UI as Browser UI
  participant API as Local API
  participant FS as Job store
  participant FF as FFmpeg and ffprobe

  U->>UI: Select demo or upload source
  UI->>API: Create job
  API->>FF: Probe source
  API->>FS: Store source and job JSON
  U->>UI: Start local simulation
  UI->>API: Simulate style
  API->>FF: Create and validate styled layer
  API->>FS: Atomically retain styled media
  U->>UI: Set frame-locked transition
  UI->>API: Render specification
  API->>FF: Render and validate composite
  API->>FS: Atomically retain MP4 and metadata
  API-->>UI: Public job and download URLs
```

The local path does not upload media. Each mutating stage records lifecycle events and hashes before returning a sanitised job representation to the interface.

### fal Generation and Recovery

```mermaid
sequenceDiagram
  participant U as User
  participant API as Local API
  participant FS as Job store
  participant F as fal

  U->>API: Approve estimated spend
  API->>FS: Mark submission started
  API->>F: Upload media and submit request
  F-->>API: Request identifier
  API->>FS: Checkpoint identifier and queue state
  loop Until terminal or polling pauses
    API->>F: Poll status
    F-->>API: Queue state or result
    API->>FS: Persist bounded status history
  end
  API->>F: Download completed video
  API->>FS: Validate and retain styled media
```

If submission may have been accepted but no request identifier was safely checkpointed, the job is marked as having an unknown submission outcome. The interface then requires confirmation that the fal dashboard was checked before allowing a retry, reducing accidental duplicate spend.

## Data Model

The central record uses schema version `inkbridge-prototype-job-v1`.

| Entity | Important fields | Purpose |
| --- | --- | --- |
| Job | UUID, timestamps, status, mode, prompt | Owns one source-to-render workflow |
| Stored media | Filename, original name, MIME type, size, SHA-256, probe metadata | Describes a local source, reference, styled layer or render |
| Transition | Effect, state direction, wipe direction, start/end seconds, feather, panel hold | Defines the deterministic composite recipe |
| fal record | Endpoint, request ID, submitted time, input, status history, retained result facts | Supports provider evidence and recovery |
| Event | Time, stage, message | Records a bounded lifecycle history |

Internal filenames and sensitive provider fields are removed when a `PublicJob` is produced. Media is exposed through controlled local URLs rather than absolute filesystem paths.

The job state machine includes:

```text
uploaded → simulating → styled → rendering → complete
uploaded → submitting → queued → in_progress → styled
submitting/queued/in_progress → cancelling → cancelled or styled
any active processing state → failed when the failure is terminal
```

Some recovery paths return a failed job to a retryable operation after explicit user action. Provider cancellation can also resolve as completed because acceptance of a cancellation request does not guarantee that execution stopped.

## Infrastructure and Deployment

The prototype runs as one Next.js process bound explicitly to `127.0.0.1`. Static interface assets, route handlers and media endpoints are served by that process. FFmpeg and ffprobe run on the same machine, while job files default to `prehack-prototype/.inkbridge-data/`.

There is no supported cloud deployment, container image, database, object store, reverse proxy or multi-instance mode. The included GitHub Actions workflow installs Node.js 22.15.0 and runs `npm run verify`, but the current repository has no commit history from which a CI result can be established.

Required runtime dependencies:

- Node.js 22.15.0 or newer.
- FFmpeg and ffprobe.
- Write access to the configured data root.
- Outbound access to fal only for provider generation.

## Scalability and Reliability

The design intentionally optimises for one local user and one active interface job, not scale.

Implemented reliability measures include:

- Atomic JSON and derivative replacement.
- Per-job mutation leases with stale-lock recovery.
- Media probing before accepting uploads or generated outputs.
- Bounded recent-job, event, provider-log and status histories.
- Retained provider request identifiers and status across refreshes.
- Four-failure pause for repeated transient provider polling errors.
- Explicit handling of ambiguous paid submissions and incomplete cancellation.
- HTTP byte-range support for media playback.

Known limitations:

- Filesystem leases do not coordinate distributed instances.
- Work runs in the request-serving process rather than a durable worker queue.
- Local storage has no backup, quota management or migration framework.
- One large or expensive media operation can consume significant local CPU and disk I/O.
- The live fal path has not been exercised with a real key, credits and rights-cleared source in this workspace.

## Security and Compliance

### Trust Boundaries

The intended boundary is a trusted local user accessing a server bound to loopback. State-changing routes check loopback host values and require a custom UI header. Media identifiers and stored filenames are validated before filesystem access.

These controls are not authentication. Another local process can forge requests, and changing the bind address or placing the prototype behind a reverse proxy would invalidate the security assumptions.

### Secrets Management

- `FAL_KEY` remains server-side and must never use a `NEXT_PUBLIC_` prefix.
- The recommended interactive mode keeps the key in server-process memory.
- Optional `.env.local` persistence is plaintext, gitignored and written with user-only permissions.
- Credentials, raw provider URLs, logs and results are removed from public records and provenance.
- Credential removal is blocked while a remote request remains active.

### Authentication and Authorisation

There is no user authentication, authorisation, tenancy model or rate limiting. This is acceptable only within the stated local prototype boundary. Any networked implementation must add all four.

### Sensitive Data and Third Parties

Source and reference media may contain personal or copyrighted material. Users must supply only rights-cleared content. Selecting fal transmits media, prompts and request metadata to a third party and may incur cost. Provider retention, safety checking, availability and billing remain external risks.

Local job data and optional credentials remain plaintext. Delete `.inkbridge-data/` and `.env.local` when testing is complete if retention is not required.

### Auditability

Job events, provider status history, request identifiers, render recipes and SHA-256 artifact hashes support local diagnosis and provenance. They do not constitute tamper-proof logs, regulatory evidence or official provider attestation.

## Observability

Observability is deliberately limited to local development needs:

- Structured lifecycle events retained in each job record.
- Bounded fal status history, queue state and retry counters.
- Sanitised errors returned to the interface.
- Next.js request and process output in the local terminal.
- Downloadable redacted provenance for completed work.

There is no central logging service, metrics backend, tracing, alerting, uptime monitoring or audit-log sink. Provider logs are retained internally in bounded form but not exposed to the browser.

## Design Decisions and Trade-offs

### Filesystem Storage Instead of a Database

Local JSON and media files minimise set-up and make recovery state inspectable during a short prototype. The trade-off is weak concurrency, no query model, no migrations, no backup and no path to horizontal scaling.

### Server-Side Media Processing

FFmpeg gives deterministic rendering, codec control and a single authoritative output independent of browser preview behaviour. It requires local binaries and can make API requests CPU-intensive.

### Approximate Browser Preview, Authoritative Export

The interface provides responsive transition feedback using browser rendering, while FFmpeg defines the exact mask, timing and continuous audio in the export. Preview and final pixels can therefore differ slightly.

### Asynchronous fal Queue With Local Checkpoints

Persisting the request identifier immediately after submission supports refresh and restart recovery. It cannot eliminate the small failure window in which fal accepts a paid request but the local process loses the response before checkpointing; explicit dashboard confirmation addresses that ambiguity operationally.

### Local-Only Security Boundary

Loopback binding avoids premature authentication and infrastructure work during interaction testing. It is intentionally incompatible with public deployment and must not be treated as a production security model.

### Fixed Output Specification

A fixed 1280×720, 25 fps output simplifies frame arithmetic, transition validation, comparison and testing. It limits source-format flexibility and would need a broader media contract in a production product.

## Future Improvements

- Rebuild the system in a clean, post-kick-off repository before using any concept in an eligible entry.
- Perform a controlled live fal submit, poll, download and cancellation test with rights-cleared media.
- Replace in-process work with durable background jobs and idempotent command handling.
- Introduce authenticated users, per-job authorisation, rate limiting and explicit tenancy boundaries.
- Store metadata in a transactional database and media in encrypted object storage.
- Use a secret manager instead of process memory or plaintext environment files.
- Add structured logs, metrics, traces and alerts with sensitive-field redaction.
- Add data-retention controls, automatic cleanup and documented backup and recovery procedures.
- Add browser-level tests, cross-platform FFmpeg verification and provider contract tests.
- Define the production deployment target, availability objective and cost controls.
- Add a formal threat model and privacy, copyright and provider-compliance review.
