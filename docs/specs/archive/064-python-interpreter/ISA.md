---
phase: learn
progress: 4/4
name: Consistent local Python interpreter
principal_stated_goal: "Okay, aanpassen dan maar"
principal_stated_goal_source: conversation
iteration: 2
resumed_at: 2026-11-26T16:10:37.782Z
resumed_from_phase: complete
---

# Consistent local Python interpreter

## Ideal State

### L3

Opening this project gives VS Code one correctly identified, working Python environment.

### L2

The local editor and backend tools share a consistent environment.

- The recorded Python version matches execution.
- VS Code identifies the environment correctly.
- The workspace selects the project environment.
- Existing backend checks keep passing.

### L1

Repair the existing local environment so its metadata, versioned executable, VS Code discovery and project interpreter setting agree, while retaining dependencies and proving backend compatibility. This is the repair you approved, with no change to application or production behavior.

## Vision

Development resumes without an interpreter warning or losing the existing dependencies.

## Scope

Repair only the ignored local virtual environment and this workspace's ignored VS Code settings. Production Python and application code are outside this repair.

## Criteria

- [x] ISC-1: The virtual environment consistently identifies its pinned Python 3.14 runtime. Falsifier: pyvenv.cfg records a version different from actual execution, or the executable resolves through the unversioned system Python alias. Evidence: metadata/runtime/symlink assertions pass for Python 3.14.9 at /usr/bin/python3.14.
- [x] ISC-2: VS Code's own Python environment resolver reports that same version without an inaccurate-environment warning. Falsifier: pet resolve reports inconsistent information. Evidence: fresh-cache pet find/resolve report 3.14.9, error=null, no inaccurate-environment warning.
- [x] ISC-3: Workspace settings explicitly select this project's .venv/bin/python. Falsifier: the setting is absent or selects another environment. Evidence: running VS Code logs its actual switch to .venv (3.14.9), source defaultInterpreterPath.
- [x] ISC-4: Backend tests pass in the repaired environment. Falsifier: pytest exits nonzero or dependency validation fails. Evidence: repaired pytest reports 199 passed (4.08s).

## Anti-criteria

- Do not alter application code, production configuration, existing unrelated changes, or installed project dependency versions.

## Test Strategy

| ISC | Verifier | Probe | Pass condition |
|---|---|---|---|
| ISC-1 | bash | `cat ../../../../.venv/pyvenv.cfg` and `../../../../.venv/bin/python --version` and `ls -l ../../../../.venv/bin/python*` | Recorded and actual versions match; executable targets versioned Python. |
| ISC-2 | bash | Installed VS Code extension `pet resolve --json` and `pet find --json` against the project environment using fresh temporary caches. | Resolver and discovery report the actual version with no inaccurate-environment warning. |
| ISC-3 | bash | `cat ../../../../.vscode/settings.json` | python.defaultInterpreterPath is ${workspaceFolder}/.venv/bin/python. |
| ISC-4 | bash | From the project root: `.venv/bin/python -B -m pip check` and `.venv/bin/python -B -m pytest tests/ -q -p no:cacheprovider` | Both commands exit zero. |

## Decisions

- This is a small inline local tooling repair using the Development skill; no application source, deploy, commit, push, or external review is involved.
- The only existing ISA covers archived ESP32 firmware work and does not govern this repair.
- Baseline: pyvenv.cfg records Python 3.13.13 and /usr/bin/python3.13, which is absent here. The existing unversioned interpreter alias runs Python 3.14.9; required packages already exist for 3.14. VS Code's current log explicitly reports inaccurate Python environment information.
- Use the available versioned Python 3.14 executable and preserve installed 3.14 packages. Production remains on its existing Python 3.13 image.
- Acceptance compares the actual installed VS Code extension's resolver with the intended consistent interpreter. The visible running editor notification is not observable through the available tools and is not inferred from a shell check.
- Baseline backend tests: 199 passed. A fresh-cache pet resolve already reports 3.14.9; the reproducible mismatch is the 3.13.13 metadata and the editor's discovery log, so resolver success alone is insufficient acceptance. Include discovery after the repair.
- Repaired with the standard-library venv upgrade for the existing 3.14 runtime without reinstalling packages, then replaced unversioned executable aliases with python3.14 and removed only the obsolete python3.13 executable alias. Original metadata, symlink targets and workspace settings were backed up under a task-specific /tmp directory.
- No deployable source was modified; independent source review and whole-application inventory are outside this local ignored-tooling repair. The installed VS Code detector/resolver and running editor's selection log provide acceptance evidence.
- The installation lacks the maintainer Bunker row runner. Development Test explicitly permits executing each row directly in this case; all four criteria were checked with local commands and assertions. write-probes reports none.
- D-auto-2026-11-26T16:10:37.782Z: Auto-resumed from complete to learn at 2026-11-26T16:10:37.782Z — iteration 2

## Status

acceptance: pass 2026-11-26 — the running VS Code Python Environments log at 17:08:09 records a change from .venv (3.13.13) to .venv (3.14.9) and selects it from defaultInterpreterPath. Both installed extension probes report a consistent 3.14.9 environment with error=null. The visible notification itself was not captured and is not claimed as visually verified.

All four criteria pass. Post-repair pytest: 199 passed in 4.08 seconds. Dependency check and metadata/settings/actual-editor-selection assertions pass. Existing README.md, deploy.sh and the untracked archived firmware ISA.html remain outside this change. No application code, production configuration, package versions, commit or push changed.
