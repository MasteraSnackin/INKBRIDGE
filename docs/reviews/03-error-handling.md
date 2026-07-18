# Error Handling Review

## Error Handling Summary

- Scope: Browser async workflows, local API routes, filesystem/media operations, credential handling and the fal queue integration.
- Main failure modes: Invalid media or transition input, unavailable local binaries, overlapping operations, filesystem failure, credential rejection, provider timeout or throttling, ambiguous paid submission, repeated poll failure, failed result retention and incomplete cancellation.
- Current gaps: API errors use human-readable strings rather than stable codes; responses do not carry request identifiers; unexpected `Error.message` values can be surfaced through the broad `safeError` helper; there is no central diagnostic log or trace correlation.
- Fixes made: Hardened the browser API client against unreachable-server and malformed/non-JSON response failures; retained compatibility with the current string error shape and a future structured `{ error: { message } }` shape; verified the existing inline recoverable-error flow.
- Verification: Type checking, linting and all 32 automated tests pass. Invalid fal key input still produces the specific inline alert `Enter the key_id:key_secret value supplied by fal`.
- Residual risks: The live fal path remains unexecuted; unexpected server faults lack a correlation identifier; error categorisation is distributed across ordinary `Error` classes and a small number of typed domain errors.

## What Is Already Strong

- Validation occurs before expensive media and provider work.
- HTTP status codes distinguish validation, forbidden, missing, conflict, unavailable and server/provider failures in the main routes.
- `JobBusyError`, `JobStateError` and fal-specific error classes separate important operational cases.
- fal submission uses an explicit timeout and is never automatically retried after an ambiguous outcome.
- The request identifier is checkpointed immediately after provider acceptance where possible.
- Four consecutive transient status or result failures pause automatic polling instead of creating a retry storm.
- Authentication and terminal provider errors stop inappropriate retries.
- Local simulation keeps the central workflow usable without fal.
- Failed renders retain the previous successful export and record a lifecycle event.
- Generated output is downloaded to a temporary file, bounded, validated and atomically retained.
- Credentials, provider storage URLs, raw results and logs are excluded from browser records and provenance.
- UI workflows provide busy, empty, recoverable error and success states, with duplicate actions disabled during active operations.

## Changes Made

`prehack-prototype/components/InkbridgeStudio.tsx` now:

- Converts a failed network connection into an actionable local-server message.
- Handles empty, HTML or otherwise unreadable responses without exposing a raw JSON parser exception.
- Uses the HTTP status as a safe fallback when an error response has no usable message.
- Accepts both the existing `{ error: "message" }` form and a future `{ error: { message: "..." } }` form.

No retry was added to mutating requests because media operations and paid provider submissions are not generally safe to repeat automatically.

## Recommended Contract

For a production or networked rebuild, use one response contract across every API route:

```json
{
  "ok": false,
  "error": {
    "code": "TRANSITION_VALIDATION_ERROR",
    "message": "The transition must finish after it begins.",
    "details": {
      "field": "endSeconds"
    },
    "requestId": "req_123"
  }
}
```

Recommended rules:

- Use stable codes for client decisions and tests.
- Include only safe, corrective user messages.
- Attach field details only to validation errors.
- Generate one request identifier at the route boundary and include it in diagnostic logs and error responses.
- Return generic copy for unexpected programming or infrastructure errors; keep the original cause in redacted server diagnostics.
- Continue to avoid automatic retries for paid submissions and other non-idempotent mutations.

## Residual Risks

- `safeError` treats most `Error.message` values as public after removing the current workspace path. A production rebuild should require an explicit public-error type and hide all other messages.
- No provider circuit breaker is necessary for this one-user local prototype, but a multi-user service would need shared backoff, rate-limit handling and a bounded degraded state.
- Local lifecycle events aid recovery but are not immutable audit logs.
- Browser error rendering is manually verified; there is no automated browser test for network loss or malformed API responses.
- Provider billing, queue status, cancellation and result-download behaviour are still assumptions until a controlled live request is completed.
