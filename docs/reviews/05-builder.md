# Builder Report

## Implemented Behaviour

The application supports the complete local prototype journey:

- Create a validated shot from uploaded media or the built-in demonstration.
- Generate a free local non-AI style layer.
- Optionally prepare a paid fal WAN 2.7 generation after explicit cost acknowledgement.
- Restore recent and unresolved jobs from local storage.
- Compare synchronised source and styled layers.
- Edit transitions on a 25 fps frame grid.
- Render Brush Shift and Panel Break MP4s through FFmpeg.
- Preserve the previous successful export if a later render fails.
- Mark exports as stale when controls change.
- Duplicate a source into another non-destructive style version.
- Stream media with byte-range support.
- Download redacted provenance and explicitly delete local jobs.

This pass added or confirmed:

- A bounded initial restoration state before the application chooses the home or remembered-job workspace.
- Safe browser messages for unreachable and unreadable local API responses.
- End-to-end production-server assertions for invalid fal key feedback.
- End-to-end production-server assertions for invalid transition feedback and non-mutation after rejection.

## Files Changed

- `prehack-prototype/components/InkbridgeStudio.tsx`
  - Initial job restoration behaviour.
  - Robust API response handling.
  - Accessible transition-control names.
- `prehack-prototype/app/globals.css`
  - Responsive restoration-state styling.
- `prehack-prototype/scripts/http-smoke.ts`
  - Invalid credential and transition error assertions.

Review reports and root documentation are outside the runtime application.

## Verification Commands and Results

- `npm run typecheck`: passed.
- `npm run lint`: passed.
- `npm test`: 32/32 passed.
- `npm run build`: passed with all expected application and API routes.
- `npm run http-smoke`: passed against an isolated production server and temporary data root.
- Browser journey: built-in demo, both transition controls, completed export, stale-output state, credential validation and responsive layout passed.

The HTTP workflow covers:

- Production application availability.
- Loopback and mutation-header security guards.
- Invalid credential validation.
- Demo creation.
- Non-destructive duplication.
- Invalid render rejection without corrupting job state.
- Brush Shift and Panel Break output.
- Media byte ranges.
- Provenance.
- Cleanup.

## Known Limitations

- No real fal key, credits or rights-cleared source were supplied, so provider submit, polling, output retention, billing and cancellation are not end-to-end verified.
- The application is intentionally local-only, unauthenticated and single-user.
- Job storage is plaintext on the local filesystem.
- FFmpeg work runs inside the request-serving process rather than a durable job worker.
- There is no supported deployment, multi-instance coordination or public API contract.
- The repository and its assets are explicitly not submission eligible.

## Recommended Next Step

Run one controlled low-cost fal generation with rights-cleared media and record the real request, queue, result and provenance behaviour. Run cancellation as a separate controlled experiment because a cancellation request may not prevent completion or billing. For any competition entry, first recreate the system from scratch in an eligible repository rather than extending this one.
