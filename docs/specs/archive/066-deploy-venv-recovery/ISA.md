# Deployment virtual environment recovery

## Ideal State

L3: The normal deploy validation survives operating-system Python upgrades and uses the same Python minor version as production.

L2: The local deployment gate owns a reliable, reproducible backend environment.

- An invalid or incompatible virtual environment is recovered automatically.
- A versioned Python 3.13 runtime remains available independently of Fedora's system Python.
- The existing validation path succeeds without manual environment repair.
- Deployment authorization and the existing validation gates are preserved.

L1: Use the production Python 3.13 minor version for the locally generated validation environment. Rebuild stale or incompatible virtual environments from a durable uv-managed runtime when uv is installed, otherwise use an available versioned system Python 3.13. Leave a healthy environment in place and run the existing deployment validation end to end; retain the normal Git and deployment boundaries.

## Vision

Running `./deploy.sh` after a Fedora upgrade needs no manual Python repair.

## Criteria and test strategy

| ID | Criterion and falsifying probe |
|---|---|
| ISC-01 | A broken `.venv/bin/python` is replaced with an executable versioned Python 3.13 environment. Falsifier: run the existing deployment validation from the currently broken environment; `python --version` differs from 3.13 or validation cannot start. |
| ISC-02 | Subsequent validations reuse a healthy 3.13 environment. Falsifier: run the initialization again and observe environment recreation. |
| ISC-03 | Backend dependencies install and all tests pass, and frontend validation gates still execute. Falsifier: `./deploy.sh validate` exits nonzero. |

Anti-criterion: no production deployment, data migration, application code change or weakening of validation gates as part of this local repair.

## Evidence

The reproduced failure was an existing virtual environment whose `python` and `python3` links targeted removed `/usr/bin/python3.14`, while Fedora now exposes Python 3.15.3. The repair uses an OS-upgrade-independent uv-managed runtime and recreates an invalid environment rather than attempting to overwrite broken links. The pip cache resides in the environment so stale global cache entries cannot interfere with validation.

- [x] ISC-01: Actual `./deploy.sh validate` rebuilt the broken `.venv` with uv-managed Python 3.13.18, then completed all validation steps. Interpreter symlink and metadata point to the managed Python installation.
- [x] ISC-02: A second complete validation retained the exact inode and modification time of `.venv/pyvenv.cfg`; no creation step ran. `pip check` reports no broken requirements.
- [x] ISC-03: `bash -n deploy.sh` and two `./deploy.sh validate` executions passed; final validation reports 200 backend tests, 88 frontend tests, lint, production build and zero vulnerabilities. The final package-manager commands emit no warnings; the existing pytest-asyncio fixture-scope deprecation warning remains unrelated to the repair.

Status: verified locally. Production has not been deployed.
