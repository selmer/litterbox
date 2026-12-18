# Tasks: Visits average weight

**Input**: [spec](spec.md), [plan](plan.md), [research](research.md), [data model](data-model.md), [UI contract](contracts/visits-summary-ui.md), [validation guide](quickstart.md).

**Tests**: Required at the UI boundary. Existing backend aggregation tests protect the reused API contract. [P] marks independent work on separate files.

## Phase 1: Setup

- [X] T001 Confirm the existing frontend and backend test commands and local toolchain from `frontend/package.json` and `docs/AGENTS.md`; retain the existing dependency manifest and lockfile format.

## Phase 2: Foundational

- [X] T002 Run the existing summary API tests in `tests/test_api_visits.py` to establish the arithmetic mean, ignored-reading exclusion, filter and partial-period frequency baseline (ISC-05).

- [X] T003 Confirm the `VisitSummaryCatOut.average_weight_kg` contract in `app/schemas.py`, `app/routers/visits.py` and `frontend/src/api/client.js`; keep the API and persisted data shape unchanged.

## Phase 3: User story 1 – Daily weight history (P1, MVP)

**Goal**: As a cat owner, I can see each cat's average daily weight immediately, whichever cat filter is selected.

**Independent test**: For a daily summary with two identified cats, distinct weights, one null reading and an unidentified record with a numeric weight, the table and cards display the correct individual values, omit aggregate duration, and retain the same weight position for All, selected cat and Unidentified.

### Tests

- [X] T004 [US1] Add daily UI contract tests in `frontend/src/pages/Visits.test.jsx` for named per-cat values, single-cat value, null/unknown weight handling, unchanged column order, equivalent mobile card values, and removal of aggregate duration (ISC-01, ISC-03, ISC-04, ISC-06).

### Implementation

- [X] T005 [US1] Add the English and Dutch Average weight label in `frontend/src/i18n/translations.js`.

- [X] T006 [US1] Render average weight from the per-cat summary payload in `frontend/src/pages/Visits.jsx` using whole grams; display labelled values for All, a single value for a selected cat, and a dash for missing/unidentified values. Replace the daily duration metric in both summary representations (ISC-01, ISC-03, ISC-04).

- [X] T007 [US1] Adapt the daily summary table and card styles in `frontend/src/App.css` to keep the weight column width stable across filters and allow long names to wrap (ISC-06).

**Checkpoint**: Run the daily story assertions in `frontend/src/pages/Visits.test.jsx`; daily weight behavior is independently usable.

## Phase 4: User story 2 – Weekly and monthly trends (P1)

**Goal**: As a cat owner, I can scan visit frequency and the individual cat's average weight over weeks and months in one view.

**Independent test**: Weekly and monthly summaries show both metrics in the required order, retain the API-provided frequency, and reuse the per-cat weight presentation and missing-value behavior for every filter.

### Tests

- [X] T008 [US2] Extend `frontend/src/pages/Visits.test.jsx` for both weekly and monthly modes, verifying frequency and weight independently in table and cards, filter stability, and preservation of the elapsed-day average (ISC-02, ISC-03, ISC-05, ISC-06).

### Implementation

- [X] T009 [US2] Add precise English and Dutch Average visits/day labels in `frontend/src/i18n/translations.js` (ISC-07).

- [X] T010 [US2] Render the existing `average_visits_per_day` alongside the shared weight presentation in weekly/monthly summary rows and cards in `frontend/src/pages/Visits.jsx` (ISC-02, ISC-03, ISC-05).

- [X] T011 [US2] Adjust weekly/monthly seven-column sizing and labelled mobile metric wrapping in `frontend/src/App.css` without changing widths when filters change (ISC-06).

**Checkpoint**: Run the weekly/monthly assertions in `frontend/src/pages/Visits.test.jsx`; both periods are independently usable.

## Phase 5: Polish and cross-cutting verification

- [X] T012 [P] Run `frontend/src/pages/Visits.test.jsx` and relevant detailed visit tests with both locales, checking drill-down, pagination, edit/delete, loading/empty/error states, and translation coverage (ISC-07).

- [X] T013 [P] Run the complete backend suite under `tests/` to verify the existing read-only aggregate contract and other behavior (ISC-05).

- [X] T014 Run the frontend lint, full Vitest suite, production build and dependency/security audit prescribed in `docs/specs/065-visits-average-weight/quickstart.md` and `docs/AGENTS.md`; resolve all warnings, vulnerabilities and errors safely, then rerun the affected gates. Keep changes scoped to the feature.

- [X] T015 Exercise all combinations of period and cat filter in desktop and mobile layouts against `docs/specs/065-visits-average-weight/contracts/visits-summary-ui.md`; capture responsive evidence including long names, null weights, and no horizontal overflow (ISC-01–07).

- [X] T016 Record criterion evidence in `docs/specs/065-visits-average-weight/spec.md`; after all checks pass, archive the completed feature directory under `docs/specs/archive/` and update `docs/IMPROVEMENT_SPECIFICATIONS.md` to point to the archived spec. Release/deploy remains separately authorized.

T015 was initially blocked by Interceptor's isolation gate (exit 6). Connectivity was restored during convergence, and the principal approved an isolated browser-window size check because VerifyViewport's CDP path is unavailable on Fedora. Desktop and mobile acceptance passed; the evidence is recorded in the spec.

## Dependencies and execution order

Setup → Foundation → US1 → US2 → Final verification → Archive. Both user stories are P1; US2 reuses the weight rendering from US1. Within each story, write the boundary tests before changing behavior. Each story can be verified at its checkpoint. The final gate requires all seven acceptance criteria and all mandatory repository checks.

### Parallel opportunities

- After the story tests and relevant UI changes are complete, translation and style work can be verified independently. US1 and US2 edit the same source and test files and should be integrated sequentially.
- After both stories, T012 (frontend interaction tests) and T013 (backend regression tests) can run in parallel. T014–T016 follow after the feature and necessary corrections are complete.

## Implementation strategy

Deliver the daily view as the first independently testable increment, then add weekly/monthly frequency beside weight and complete responsive and regression verification. The full requested feature comprises both P1 stories; archive only after both are verified.

## Phase 6: Convergence

- [X] T017 Ensure `frontend/src/pages/Visits.jsx` renders summary metrics only for the matching successful period, cat filter and page; while a different request is pending or fails, preserve a clear loading/error state and stable summary structure. Add delayed-response, rapid-filter and failed-request assertions with distinguishable period/filter values in `frontend/src/pages/Visits.test.jsx` per ISC-02, ISC-03, ISC-05 and ISC-06 (partial). Evidence: the render uses live `mode` and `selectedCat` immediately while `summaries` retains the last response until the new request succeeds; an old daily value can consequently appear under a weekly label, including after a failed request.

- [X] T018 Strengthen `tests/test_api_visits.py` with independent weekly/monthly per-cat mean assertions using distinct cats, multiple readings on different days, ignored/missing readings and a selected-cat query; distinguish period and filter results in `frontend/src/pages/Visits.test.jsx` fixtures per ISC-02, ISC-03, ISC-05 and Constitution I (partial). Evidence: the existing weekly/monthly API test asserts grouping/counts but no per-cat average weight, and the UI mock returns identical weights and visit frequency for every period.

- [X] T019 Restore connectivity of the isolated Interceptor test browser using its documented preflight; run the responsive scenarios in `docs/specs/065-visits-average-weight/quickstart.md`, capture desktop/mobile evidence, and resolve any resulting layout defects per ISC-06 and T015 (partial). Evidence: the recorded acceptance preflight failed with exit 6 and the extension disconnected. The repeated preflight passed and desktop/mobile acceptance is now complete.

Execution dependencies: complete T017 and T018 and rerun the affected tests before T019/T015. Complete T016 archival only after all convergence work and responsive acceptance pass. The original task IDs and status are preserved.
