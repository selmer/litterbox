# Cat event form stability

## Ideal State

L3: Cat lifecycle events can be entered and saved reliably, and the deploy validation is deterministic.

L2: The form keeps its data across ordinary interactions.

- The default occurrence date is the current local day.
- The fallback language context remains stable across renders.
- A draft survives entering its details without redundant fetches.
- Existing event interactions and deployment validation remain reliable.

L1: Keep the fallback language context referentially stable and format a Date instance in the local calendar. Prove the existing event workflow with component regression tests and the normal deploy validation, with no change to persistence or API semantics.

## Vision

A cat event form opens with today's local date and preserves the operator's draft during ordinary renders.

## Criteria and test strategy

| ID | Criterion and falsifying probe |
|---|---|
| ISC-01 | The initial form date equals the current local calendar date. Falsifier: the date field is empty or differs from the local day in the CatDetail component test. |
| ISC-02 | The fallback language context has stable identity, so ordinary renders do not refetch cat data or reset form input. Falsifier: the CatDetail test detects more than one profile/events/cats request or loses entered text. |
| ISC-03 | Existing event creation, edit, shared-event flows and the full deploy validation pass. Falsifier: `./deploy.sh validate` exits nonzero. |

Anti-criterion: no changes to the event API, persisted data model, or deployment gates.

## Evidence

Before the fix, the two new component tests fail: the date is blank and the cat profile request occurs twice. The original intermittent creation failure reported zero API calls and an empty form after its attempted submission.

- [x] ISC-01: The new local-date test fails before and passes after the fix. Interceptor displays `2026-12-18` in the built preview, then successfully saves a synthetic event. Pixel capture: `/tmp/litterbox-067-event.png`.
- [x] ISC-02: The new draft and request-count test fails before (two profile requests) and passes after (one request to each endpoint and preserved title). Four consecutive focused test runs passed all nine CatDetail tests.
- [x] ISC-03: `./deploy.sh validate` exits zero with 200 backend tests, 90 frontend tests, lint, production build and zero vulnerabilities.

Status: verified locally; production deployment remains a separate action.
