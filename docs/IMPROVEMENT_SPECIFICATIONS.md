# Litterbox Improvement Specifications

Generated from a repository assessment on 2026-05-16. This document is a specification index only; it does not authorize implementation without an explicit follow-up request.

Individual improvement specifications now live in `docs/specs/`. That directory is the canonical location for active feature and improvement specs. Built specs move to `docs/specs/archive/` as the final cleanup step after implementation.

## Assessment Scope

Reviewed backend, frontend, tests, deployment scripts, migrations, and existing documentation. Key source areas inspected:

- Backend: `app/main.py`, `app/poller.py`, `app/models.py`, `app/schemas.py`, `app/routers/*`
- Frontend: `frontend/src/App.jsx`, `frontend/src/pages/*`, `frontend/src/components/*`, `frontend/src/api/client.js`
- Operations: `Dockerfile`, `docker-compose.yml`, `deploy.sh`, `requirements.txt`, `frontend/package.json`
- Tests and docs: `tests/*`, `frontend/src/**/*.test.jsx`, `README.md`, `docs/*`

Verification could not be executed during the original assessment because `pytest`, `npm`, and `docker` were not installed, and the default command sandbox could not start because `bubblewrap` was unavailable.

## Specification-First Working Rule

No application code change should be made unless a written specification exists first. For this repository, an implementation-ready specification should include:

- Problem statement and affected users/operators.
- Current behavior with file references.
- Proposed behavior.
- Data model, API, UI, and configuration impacts, if any.
- Acceptance criteria.
- Verification plan.
- Rollback or migration notes when runtime data can be affected.

After a spec is implemented and verified, move it from `docs/specs/` to `docs/specs/archive/` and update this index link.

## Specification Index

| # | Specification | Priority |
|---|---|---|
| 068 | [PostgreSQL 19 Upgrade and Migration](specs/archive/068-postgresql-19-upgrade/spec.md) | P1 |
| 067 | [Cat Event Form Stability](specs/archive/067-cat-event-form-stability/ISA.md) | P1 |
| 066 | [Deployment Virtual Environment Recovery](specs/archive/066-deploy-venv-recovery/ISA.md) | P1 |
| 065 | [Visits Average Weight](specs/archive/065-visits-average-weight/spec.md) | P1 |
| 063 | [E-paper HTTPS Connection](specs/archive/063-2026-11-11-epaper-https/ISA.md) | P1 |
| 001 | [Pydantic v2 Config Deprecation Cleanup](specs/archive/001-2026-05-16-pydantic-v2-config-deprecation-cleanup.md) | P2 |
| 002 | [Frontend Lint Gate Cleanup](specs/archive/002-2026-05-16-frontend-lint-gate-cleanup.md) | P1 |
| 003 | [Frontend Dependency Audit Cleanup](specs/archive/003-2026-05-16-frontend-dependency-audit-cleanup.md) | P1 |
| 004 | [Local npm Global Config Warning Cleanup](specs/archive/004-2026-05-16-local-npm-global-config-warning-cleanup.md) | P2 |
| 005 | [Accurate Runtime Health and Poller Status](specs/archive/005-2026-05-16-accurate-runtime-health-and-poller-status.md) | P0 |
| 006 | [Durable Poller State and Restart Recovery](specs/archive/006-2026-05-16-durable-poller-state-and-restart-recovery.md) | P0 |
| 007 | [API Domain Validation and Referential Integrity](specs/archive/007-2026-05-16-api-domain-validation-and-referential-integrity.md) | P1 |
| 008 | [Safe and Durable Cat Photo Storage](specs/archive/008-2026-05-16-safe-and-durable-cat-photo-storage.md) | P1 |
| 009 | [Deterministic and Scalable Dashboard Queries](specs/archive/009-2026-05-16-deterministic-and-scalable-dashboard-queries.md) | P1 |
| 010 | [Time-Series Weight Chart Correctness](specs/archive/010-2026-05-16-time-series-weight-chart-correctness.md) | P1 |
| 011 | [Frontend Data Fetching, Error States, and Freshness](specs/archive/011-2026-05-16-frontend-data-fetching-error-states-and-freshness.md) | P1 |
| 012 | [Deployment and Release Pipeline Hardening](specs/archive/012-2026-05-16-deployment-and-release-pipeline-hardening.md) | P1 |
| 013 | [Documentation and Test Coverage Trustworthiness](specs/archive/013-2026-05-16-documentation-and-test-coverage-trustworthiness.md) | P2 |
| 014 | [Tuya Excretion Log Reconciliation](specs/archive/014-2026-05-16-tuya-excretion-log-reconciliation.md) | P0 |
| 015 | [Light Professional Dashboard Theme](specs/archive/015-2026-05-16-light-professional-dashboard-theme.md) | P1 |
| 016 | [Dark Elegant Dashboard Theme](specs/archive/016-2026-05-16-dark-elegant-dashboard-theme.md) | P1 |
| 017 | [Future Dashboard Design Enhancements](specs/archive/017-2026-05-16-future-dashboard-design-enhancements.md) | P2 |
| 018 | [ESP32 E-Paper Display View](specs/archive/018-2026-05-16-esp32-epaper-display-view.md) | P1 |
| 019 | [UI Review Remediation Roadmap](specs/archive/019-2026-05-17-ui-review-remediation-roadmap.md) | P1 |
| 020 | [UI Foundation Polish Pass](specs/archive/020-2026-05-17-ui-foundation-polish-pass.md) | P1 |
| 021 | [Navigation and Icon System](specs/archive/021-2026-05-17-navigation-and-icon-system.md) | P1 |
| 022 | [Visits Screen Redesign](specs/archive/022-2026-05-17-visits-screen-redesign.md) | P1 |
| 023 | [Cats Screen Redesign](specs/archive/023-2026-05-17-cats-screen-redesign.md) | P1 |
| 024 | [Chart and Dashboard Refinement](specs/archive/024-2026-05-17-chart-and-dashboard-refinement.md) | P2 |
| 025 | [Visit Duration Evidence and Diagnostics](specs/archive/025-2026-05-17-visit-duration-evidence-and-diagnostics.md) | P0 |
| 026 | [Weight History Diagnostics and Mutation Consistency](specs/archive/026-2026-05-17-weight-history-diagnostics-and-mutation-consistency.md) | P1 |
| 027 | [Visit ID UI Consistency](specs/archive/027-2026-05-17-visit-id-ui-consistency.md) | P2 |
| 028 | [E-Paper Weight Comparison Display](specs/archive/028-2026-05-17-epaper-weight-comparison-display.md) | P1 |
| 029 | [Visit Correction Workflow](specs/archive/029-2026-05-17-visit-correction-workflow.md) | P0 |
| 030 | [Weight Trend Confidence](specs/archive/030-2026-05-17-weight-trend-confidence.md) | P0 |
| 031 | [Cat Health Signals](specs/archive/031-2026-05-17-cat-health-signals.md) | P1 |
| 032 | [Device and Data Diagnostics Screen](specs/archive/032-2026-05-17-device-and-data-diagnostics-screen.md) | P1 |
| 033 | [E-Paper Display Profiles](specs/033-2026-05-17-epaper-display-profiles.md) | P2 |
| 034 | [Early Cat Identification and Match Diagnostics](specs/archive/034-2026-05-18-early-cat-identification-and-match-diagnostics.md) | P1 |
| 035 | [Cat Lifecycle Events and Birthdays](specs/archive/035-2026-05-18-cat-lifecycle-events-and-birthdays.md) | P1 |
| 036 | [Trusted Duration and Adaptive Visit Polling](specs/archive/036-2026-05-18-trusted-duration-and-adaptive-visit-polling.md) | P0 |
| 037 | [Visits ID Visibility Cleanup](specs/archive/037-2026-05-18-visits-id-visibility-cleanup.md) | P2 |
| 038 | [OpenAPI and Swagger Documentation](specs/archive/038-2026-05-18-openapi-and-swagger-documentation.md) | P2 |
| 039 | [Backup and Restore](specs/archive/039-2026-05-18-backup-and-restore.md) | P1 |
| 040 | [E-Paper Two-Cat Label Overlap Polish](specs/archive/040-2026-05-18-epaper-two-cat-label-overlap-polish.md) | P1 |
| 041 | [Visits Row Action Menu Cleanup](specs/archive/041-2026-05-19-visits-row-action-menu-cleanup.md) | P2 |
| 042 | [Dutch Localization and Language Setting](specs/archive/042-2026-05-19-dutch-localization-and-language-setting.md) | P1 |
| 043 | [Cat Deactivation Action De-emphasis](specs/archive/043-2026-05-19-cat-deactivation-action-de-emphasis.md) | P2 |
| 044 | [Dashboard Weight Chart Height Alignment](specs/archive/044-2026-05-19-dashboard-weight-chart-height-alignment.md) | P2 |
| 045 | [Local Day Boundary for Today Metrics](specs/archive/045-2026-06-08-local-day-boundary-for-today-metrics.md) | P1 |
| 046 | [Diagnostics Under Admin Navigation](specs/archive/046-2026-06-08-diagnostics-under-admin-navigation.md) | P2 |
| 047 | [Device Fault Dashboard Banner](specs/archive/047-2026-06-08-device-fault-dashboard-banner.md) | P1 |
| 048 | [Shared Cat Lifecycle Events](specs/archive/048-2026-06-10-shared-cat-lifecycle-events.md) | P1 |
| 049 | [Visits Aggregate History View](specs/archive/049-2026-06-15-visits-aggregate-history-view.md) | P1 |
| 050 | [Visits Partial Period Averages](specs/archive/050-2026-06-15-visits-partial-period-averages.md) | P1 |
| 051 | [Responsive Data Layout Standardization](specs/archive/051-2026-06-18-responsive-data-layout-standardization.md) | P1 |
| 052 | [Action Menu Affordance Polish](specs/archive/052-2026-06-18-action-menu-affordance-polish.md) | P2 |
| 053 | [Admin Information Architecture and Danger Zone](specs/archive/053-2026-06-18-admin-information-architecture-and-danger-zone.md) | P1 |
| 054 | [Semantic Color and Theme Balance](specs/archive/054-2026-06-18-semantic-color-and-theme-balance.md) | P2 |
| 055 | [Modal Accessibility and Ergonomics](specs/archive/055-2026-06-18-modal-accessibility-and-ergonomics.md) | P1 |
| 056 | [Diagnostics Scan and Payload Disclosure](specs/archive/056-2026-06-18-diagnostics-scan-and-payload-disclosure.md) | P2 |
| 057 | [Commodore 64 Theme](specs/archive/057-2026-06-18-commodore-64-theme.md) | P2 |
| 058 | [Repository Hygiene and Generated File Cleanup](specs/archive/058-2026-06-19-repository-hygiene-and-generated-file-cleanup.md) | P1 |
| 059 | [AI Agent and Planning Documentation Consolidation](specs/archive/059-2026-06-19-ai-agent-and-planning-documentation-consolidation.md) | P2 |
| 060 | [Frontend Assets and Documentation Structure Cleanup](specs/archive/060-2026-06-19-frontend-assets-and-documentation-structure-cleanup.md) | P2 |
| 061 | [Secret History Audit and Remediation](specs/archive/061-2026-06-19-secret-history-audit-and-remediation.md) | P1 |
| 062 | [Admin Tuya Configuration Management](specs/archive/062-2026-06-20-admin-tuya-configuration-management.md) | P1 |
