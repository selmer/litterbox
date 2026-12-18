# Validation guide

## Automated checks after implementation

- Run backend verification from the repository root with `.venv/bin/python -m pytest tests/test_api_visits.py -v` and the full backend suite (`.venv/bin/python -m pytest tests/ -v`), using the existing mocked device tests.
- From `frontend/`, run `bun run lint`, `bun run test -- --run src/pages/Visits.test.jsx`, `bun run test -- --run`, and `bun audit`. Required package-manager and security-audit findings must be resolved. Run `bun run build` to validate the production bundle.
- Use fixtures with two named cats, distinct averages, a null average and an unidentified visit with a numeric weight. Assert each result in the [UI contract](contracts/visits-summary-ui.md). Preserve the existing visit-frequency denominator and drill-down assertions.

## Responsive verification

Open the Visits page in the development browser with the normal API or controlled fixtures. Check both desktop and mobile layouts.

1. Per day, All: verify separate labelled weights and no aggregate duration; select each cat and verify the weight column remains in place.
2. Per week and Per month: verify frequency and weight are independent, correctly labelled and stable on filter changes.
3. Select Unidentified and inspect a bucket without usable weight: confirm the dash, stable layout and no fabricated average.
4. Switch languages, open Details, and verify individual weights/durations and returning to summary. Check overflow at mobile widths, including long cat names.

Capture browser evidence for the relevant desktop/mobile states. No feature behavior is considered verified until implemented and tested.
