# Implementation plan: Visits average weight

**Feature**: `065-visits-average-weight` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

## Summary

Replace the daily duration average with a dedicated average-weight column. Keep average visits per day in weekly and monthly views, with the weight column beside it. In All mode, show separate, named values for each identified cat. Keep weight in the same position as filters change. Use existing `VisitSummaryCatOut.average_weight_kg` values.

## Technical Context

- Language/runtime: React 19, Vite 8 and Node 22 production build; FastAPI/Python 3.13 backend.
- Source: `frontend/src/pages/Visits.jsx` renders both tables and cards; `frontend/src/App.css` governs summary widths and breakpoints; `frontend/src/i18n/translations.js` supplies English/Dutch labels.
- API: existing `getVisitSummary` in `frontend/src/api/client.js` calls `GET /visits/summary`. `app/routers/visits.py` and `app/schemas.py` already expose per-cat weights, visit counts and period averages.
- Storage, migrations, security, external integrations: no changes. Existing response, timezone boundaries, ignored-weight filtering, error and empty states remain applicable.
- Testing: Vitest/Testing Library, existing pytest summary tests and desktop/mobile browser verification. Production deploy is through the existing Docker/deploy path, subject to separate authorization.

## Constitution Check

Pass before research and after design. Existing module boundaries, API/firmware and backup contracts, data durability, privacy and duration trust are preserved. The frontend consumes existing aggregates and uses no additional dependencies. Required tests, lint, dependency audit and responsive verification are identified in [quickstart.md](quickstart.md). No migration or complexity exception is required.

## Design and implementation sequence

1. Change summary table and mobile card metrics in `frontend/src/pages/Visits.jsx`: remove daily average duration; render per-cat average weights from the existing summary payload; retain the weekly/monthly average daily visit count. See [UI contract](contracts/visits-summary-ui.md).
2. Update scoped styles in `frontend/src/App.css` for stable widths and wrapping. Keep the weight column visible for All, individual and Unidentified filters. Use specific English/Dutch labels in `frontend/src/i18n/translations.js` and consistent gram formatting with `frontend/src/components/VisitsList.jsx`.
3. Extend `frontend/src/pages/Visits.test.jsx` fixtures and assertions for multiple cats, selected cat, unidentified visits, missing weights and all three modes. Preserve detail, filter, pagination, edit and delete coverage. Run existing backend aggregate tests for the unchanged calculation.
4. Run verification in [quickstart.md](quickstart.md). Inspect both responsive representations before release.

## Project structure

```text
docs/specs/065-visits-average-weight/
  spec.md
  plan.md
  research.md
  data-model.md
  contracts/visits-summary-ui.md
  quickstart.md
frontend/src/
  pages/Visits.jsx
  pages/Visits.test.jsx
  App.css
  i18n/translations.js
tests/test_api_visits.py (existing verification)
```

Rollback: revert the frontend change; no persisted data or API shape is affected.
