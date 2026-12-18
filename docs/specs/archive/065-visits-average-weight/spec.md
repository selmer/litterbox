# Feature specification: Visits average weight

## Ideal State

L3: The Visits history lets the operator track each cat's weight and visit frequency at a glance, with a stable table and compact mobile cards.

L2: Each period presents meaningful metrics for the selected cats.

- Daily history shows average weight in place of average duration.
- Weekly and monthly history shows average visits per day alongside average weight.
- The weight column remains visible when changing cat filters; each identified cat has its own value.
- Missing readings and unidentified visits are explicitly distinguishable from measured weights.

## Vision

The operator can spot a weight change for either cat without opening visit details or losing their place when changing filters.

## Requirements and acceptance criteria

| ID | Criterion | Falsifying probe |
|---|---|---|
| ISC-01 | Every daily summary shows an Average weight column and no average-duration column. | Render daily summary with known weights and duration; inspect headers and cells. |
| ISC-02 | Weekly and monthly summaries show both Average visits/day and Average weight. | Render both modes and assert visit frequency and weight independently. |
| ISC-03 | All-cats summaries show each identified cat's average with its name in one weight column; selecting a cat shows its own average in the same column. | Render two cats with distinct weights, switch the filter, and compare column order and values. |
| ISC-04 | Missing usable weight displays a dash; unidentified visits never generate a cat weight, including in the Unidentified filter. | Render null averages and unidentified records with non-null weight. |
| ISC-05 | Weight uses the existing per-bucket arithmetic mean and excludes ignored readings; existing visit-frequency denominators and filters are preserved. | Existing API boundary tests plus frontend fixture checks for the returned values. |
| ISC-06 | Desktop and mobile show equivalent metrics, with stable metric positions across cat filters and no horizontal overflow on mobile. | Render all modes and filters, inspect responsive layouts at supported breakpoints. |
| ISC-07 | English and Dutch labels are specific to weight and visit frequency; individual visit duration, edit/delete, pagination and drill-down remain available. | Translation assertions and existing Visits interaction tests. |

Anti-criteria: no blended average across cats; no weight inferred from an unidentified visit; no API/schema changes or additional data queries for this feature.

## Test strategy

| Criteria | Evidence required during implementation |
|---|---|
| ISC-01–04, ISC-07 | `frontend/src/pages/Visits.test.jsx` assertions for modes, filters, missing values, translation and regression behavior |
| ISC-05 | `tests/test_api_visits.py` summary, ignored-weight and partial-period tests |
| ISC-06 | Responsive desktop/mobile browser checks and component assertions |

## Implementation evidence (2026-12-18)

| Criterion | Status | Evidence |
|---|---|---|
| ISC-01 | Pass | Daily summary UI contract assertions pass; no aggregate duration. |
| ISC-02 | Pass | Distinct weekly/monthly frequency and weight assertions pass; delayed and superseded responses cannot render under another period. |
| ISC-03 | Pass | Distinct labelled weights, selected cat, stable header order, failed filter/retry and page transition assertions pass. |
| ISC-04 | Pass | Null and unidentified weight assertions pass. |
| ISC-05 | Pass | 47 visit API tests and full 200-test backend suite pass in disposable Python 3.13 environment, including separate weekly/monthly means, ignored/missing readings and cat-filter averages. |
| ISC-06 | Pass | All 12 period/filter combinations verified in Interceptor at desktop 1681px, isolated mobile 500px and nested 390px actual layout viewport; document and cards have no horizontal overflow; header positions remain stable across filters. Independent real-browser acceptance passed. |
| ISC-07 | Pass | English/Dutch label assertions, loading/empty/retry states and existing detail and interaction tests pass; full 88-test frontend suite passes. Interceptor confirmed Dutch headers, detail weight/duration and return to daily summary. |

The initial new UI tests failed as intended before implementation and pass afterward. Lint and production build pass. The initial package-lock audit reported 63 vulnerabilities. Targeted semver-compatible updates of Axios, React Router, Vite, Vitest and affected transitive dependencies resolved the findings; `bun audit` on the production package-lock reports no vulnerabilities. The existing npm-compatible lockfile format is preserved. The local virtualenv's Python 3.14 interpreter is absent, so the backend checks ran in a separate disposable environment using the production Python 3.13 version. The suite emits an existing pytest-asyncio fixture-scope deprecation warning. The source change adds no additional queries, new API fields or database schema changes.

The convergence tests reproduced three stale-result failures before the fix. The view now associates summary data and pagination with its requested period, cat and page, preserves the header during loading/error, and rerenders only results from the matching request. The final lint, build and audit gates passed again.

## Browser acceptance

Acceptance: pass, 2026-12-18. Interceptor's isolated desktop profile reconnected. VerifyViewport's CDP command is unavailable on Fedora's browser-only install; the principal explicitly approved a new isolated mobile test window. Vivaldi enforces a 500px minimum top-level viewport, so a real same-origin nested layout viewport at 390px was also exercised in that window. The preview served the actual production build with controlled synthetic responses. All 12 combinations were inspected at each viewport. The existing mobile navigation can scroll inside its own row; summary cards and filter groups remain within their viewport. A desktop compositor capture confirmed the Details chip was correctly positioned despite earlier DOM-render capture artifacts. An independent reviewer inspected all six captures and independently probed both desktop and the 390px frame, with no outstanding discrepancy against the approved UI contract.

Local verification captures: `/tmp/litterbox-065-day-all.png`, `/tmp/litterbox-065-week-all.png`, `/tmp/litterbox-065-month-cat.png`, `/tmp/litterbox-065-desktop-pixel.png`, `/tmp/litterbox-065-mobile-week.png`, `/tmp/litterbox-065-mobile390-week.png`.

Status: implemented and verified locally; completed feature archived. No deployment has been requested or performed.
