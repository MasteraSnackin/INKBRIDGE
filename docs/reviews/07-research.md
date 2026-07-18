# fal Integration Research

## Research Question

Are INKBRIDGE's change-sensitive fal assumptions—model identifier, input and output schema, price, queue lifecycle, cancellation and retention—still supported by current official documentation on 18 July 2026, and what should change before a paid test?

## Sources Checked

- [fal WAN 2.7 Edit Video model page](https://fal.ai/models/fal-ai/wan/v2.7/edit-video), checked 18 July 2026.
- [fal WAN 2.7 Edit Video API schema](https://fal.ai/models/fal-ai/wan/v2.7/edit-video/api), checked 18 July 2026.
- [fal asynchronous inference and queue documentation](https://fal.ai/docs/documentation/model-apis/inference/queue), checked 18 July 2026.
- [fal JavaScript queue client reference](https://fal.ai/docs/api-reference/client-libraries/javascript/queue), checked 18 July 2026.
- [fal data retention and storage documentation](https://fal.ai/docs/documentation/model-apis/media-expiration), checked 18 July 2026.
- [fal JavaScript storage client reference](https://fal.ai/docs/api-reference/client-libraries/javascript/storage), checked 18 July 2026.
- [fal request error types](https://fal.ai/docs/documentation/model-apis/request-errors), checked 18 July 2026.
- [npm package record for `@fal-ai/client`](https://www.npmjs.com/package/@fal-ai/client), queried through the npm registry on 18 July 2026.

Only official fal documentation and the primary package registry were used for technical claims.

## Findings

### Confirmed Facts

- `fal-ai/wan/v2.7/edit-video` remains the documented endpoint for instruction editing, reference-image editing and style transfer.
- The published price remains US$0.10 per second.
- The installed `@fal-ai/client` version 1.10.1 is also the latest version returned by the npm registry.
- The model accepts MP4 or MOV input from 2–10 seconds and up to 100 MB. INKBRIDGE's 25 MB and 16:9 limits are intentionally stricter prototype constraints.
- The submitted fields used by INKBRIDGE remain in the documented schema:
  - `prompt`
  - `video_url`
  - optional `reference_image_url`
  - `resolution: "720p"`
  - `aspect_ratio: "16:9"`
  - `duration: "0"` to match input duration
  - `audio_setting: "origin"`
  - integer `seed` from 0 to 2,147,483,647
  - `enable_safety_checker: true`
- The documented result contains `video`, `seed` and optional `actual_prompt`, matching the current result extraction.
- Queue status uses `IN_QUEUE`, `IN_PROGRESS` and `COMPLETED`. Completed status can carry human-readable `error` and machine-readable `error_type` data.
- fal automatically retries qualifying queued infrastructure failures. INKBRIDGE's own polling retries do not resubmit the paid request and therefore do not duplicate that provider retry mechanism.
- Cancellation is separate from the status lifecycle:
  - `202 CANCELLATION_REQUESTED` means only that cancellation was accepted; an in-progress request can still complete.
  - `400 ALREADY_COMPLETED` means completion won the race.
  - `404 NOT_FOUND` means fal has no request with that identifier.
- The current INKBRIDGE cancellation strategy is appropriately conservative: it retains and continues checking unresolved work rather than treating a cancellation request as final.
- The installed JavaScript client supports lifecycle settings for direct uploads and generated objects. INKBRIDGE requests seven-day media expiry for both.
- fal CDN input and output URLs are publicly accessible to anyone who has the URL until expiry.
- fal request JSON inputs and outputs are stored for 30 days by default unless `X-Fal-Store-IO: 0` is supplied. INKBRIDGE does not currently disable this request history.

### Corrections Made

- Updated the verified pricing/schema date from 15 July to 18 July 2026 in the interface, prototype README and provenance metadata.
- Corrected retention wording so it no longer implies that every provider data class expires after seven days.
- Added explicit disclosure that:
  - Uploaded and generated media request a seven-day expiry.
  - fal media URLs are publicly accessible to anyone who has the URL until expiry.
  - Request JSON is retained for 30 days by default.

### Evidence-Based Inferences

- Keeping request-history storage enabled is presently useful for this prototype because its ambiguous-submission recovery instructs the user to inspect the fal dashboard before risking a second charge.
- Disabling request-history storage would improve privacy but would weaken that recovery procedure unless INKBRIDGE retained stronger independent submission evidence.
- Polling is acceptable for a local single-user prototype. Webhooks would add little value without a stable public endpoint and signature-verification boundary.

## Options

### Option A: Keep Queue Polling and Current Retention

Benefits:

- Matches the local-only architecture.
- Preserves dashboard history for ambiguous paid-submission checks.
- Requires no public webhook endpoint.
- Current code and official schema align.

Trade-offs:

- fal stores request JSON for 30 days.
- The browser performs repeated local status requests while a job is active.

### Option B: Disable Request JSON Storage

Send `X-Fal-Store-IO: 0` on submission.

Benefits:

- Reduces provider-side retention of prompts and request/response JSON.

Trade-offs:

- Dashboard history may no longer provide the evidence required by the current ambiguous-submission recovery flow.
- Media lifecycle is separate; this does not make fal CDN media private or delete uploaded input files.

### Option C: Use Webhook Completion in a Deployed Rebuild

Benefits:

- Removes continuous client-driven polling.
- Provides a natural server-side event for result retention and observability.

Trade-offs:

- Requires a stable public HTTPS endpoint, signature verification, replay protection, idempotency and authenticated job ownership.
- Does not fit the current loopback-only prototype.

## Recommendation

Keep Option A for this disposable local prototype. The current endpoint, schema, queue model, price constant and lifecycle settings remain supported. Preserve the new retention disclosure and do not change request-history behaviour immediately before a paid test.

Before a networked or production rebuild, make data-retention policy an explicit product choice. If privacy takes priority over dashboard recovery, adopt `X-Fal-Store-IO: 0` only after designing independent, durable submission evidence.

Also retain fal's machine-readable `error_type` in a redacted diagnostic field during a future implementation. It would improve retry classification and support investigation without exposing raw provider messages.

## Unknowns

- Whether fal will accept this exact request from the user's account and credential scope.
- Actual billable units and final charge for the chosen source clip.
- Queue time and inference time during the demonstration window.
- Whether WAN 2.7 output will preserve motion, framing, duration and audio closely enough for the intended transition.
- Actual cancellation timing for this managed model.
- Whether the requested seven-day lifecycle appears exactly as expected for both uploaded and generated media in the user's account.
- Whether safety filtering or prompt rewriting changes the intended output.

These unknowns cannot be resolved by documentation or local simulation.

## Next Experiment

Use one rights-cleared 2–3 second 16:9 clip with no reference image:

1. Confirm the current model page still shows US$0.10 per second immediately before submission.
2. Use an API-scoped key and record the dashboard balance before submission.
3. Submit once through INKBRIDGE and confirm the request identifier is checkpointed locally.
4. Refresh the browser while the request is active and verify status recovery.
5. Retain and probe the result, render one transition and export provenance.
6. Compare the charged amount, provider result and lifecycle settings with the estimate and record.
7. Test cancellation with a separate request; do not mix cancellation with the first success-path experiment.

The experiment requires explicit authority to use the source media and incur the provider charge.
