# Debug Report

## Root Cause

Two deterministic interface defects were confirmed during the audit.

### Unnamed Transition Sliders

The Begins, Completes, Panel hold and Brush edge range inputs relied on their surrounding `<label>` elements for accessible names. In the tested browser accessibility tree, the controls were exposed only as unnamed sliders with values. Dynamic `aria-valuetext` described each value but did not name the control.

Hypotheses considered:

1. The nested label content was not producing a stable accessible name because it combined headings and live output text. This matched the browser evidence.
2. CSS or the custom control layout was hiding the label from the accessibility tree. No hiding rule was present.
3. The browser snapshot omitted valid names. This was rejected after an explicitly labelled preview slider appeared correctly in the same snapshot.

### Incorrect Initial Screen During Job Restoration

The initial effect fetched a requested or remembered job asynchronously, while the component rendered `job === null` as the complete new-shot screen immediately. Returning users therefore saw an empty/start state briefly before the restored workspace replaced it.

Hypotheses considered:

1. Recent-job loading was activating the workspace. It only updates the recent list and could not set the active job.
2. The `inkbridge:lastJob` restoration was racing the initial render. Source tracing and reproduction confirmed this cause.
3. The server was returning the wrong page. The server returned the expected application shell; the divergence occurred in client state.

## Fix

- Added stable `aria-label` values to the four transition range inputs in `prehack-prototype/components/InkbridgeStudio.tsx`.
- Added an explicit initial restoration state so the new-shot and empty-state content is withheld until the requested or remembered job lookup resolves.
- Added a neutral loading presentation and responsive styling in `prehack-prototype/app/globals.css`.
- Clear a stale `?job=` URL as well as the remembered identifier if restoration fails, preventing repeated failed restoration on reload.
- Kept provider logic, media processing and unrelated layout unchanged.

## Verification

- Command: `npm run typecheck && npm run lint && npm test`
- Result: passed; 32/32 tests passed with no type or lint errors.
- Browser check: passed on the restored completed demo workspace.
- Browser semantics now expose:
  - `Transition start time`
  - `Transition end time`
  - `Panel hold duration`
  - `Brush edge width`
- The remembered job reload resolves directly from a bounded loading state into the workspace instead of rendering the new-shot form first.

## Residual Risk

- The restoration state is brief on a healthy local filesystem, so timing behaviour was verified through state tracing and final browser output rather than a deliberately delayed request.
- There is still no automated browser accessibility test to prevent these names from regressing.
- The live fal path remains unverified and was not part of these interface fixes.

## Follow-up

Add a small browser regression check that delays or controls the initial job response, asserts the neutral restoration state, and verifies all transition controls by accessible role and name.
