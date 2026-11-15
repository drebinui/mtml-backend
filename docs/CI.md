# Continuous integration

`.github/workflows/ci.yml` runs on every push to `main`, including merges into that branch.
Pushes to other branches and pull request events do not trigger this workflow.

The Ubuntu runner uses Node.js 24, matching the Dockerfile, and executes these steps:

1. Install locked dependencies with `npm ci`.
2. Run `npm run lint`.
3. Run `npm run typecheck` for application and test sources.
4. Run `npm test` with `TEST_DATABASE_URL` and `TEST_REDIS_URL` set to temporary PostgreSQL 18 and Redis 8 services.
5. Run `npm run build`.
6. Build the Dockerfile's `runtime` target as `mtms-backend:ci`.

Any failed step fails the job and prevents subsequent steps from running. View results
and step logs in the repository's **Actions** tab on GitHub.

The database is named `mtms_ci_test` and is reachable on the runner's loopback address,
matching the integration tests' safety checks. Its credentials are disposable test values,
not repository secrets. Existing tests create their own schemas and apply migrations;
no separate migration command or application environment file is needed.
Redis integration tests use dedicated database 15 and randomized namespaces, with cleanup
restricted to keys written by the tests. HTTP dependency probes remain injected.

The Docker build also runs its existing checks internally. Its external PostgreSQL and Redis
tests are skipped inside the build; the preceding workflow test step runs them against real services.
Docker smoke tests (`npm run test:docker`) remain a separate local check.
The image is used for build validation and is not uploaded or deployed.

## Local linting

Run `npm run lint` to check JavaScript and TypeScript sources, tests and configuration.
Run `npm run lint:fix` to apply available automatic fixes, then review the diff.
Both commands fail on warnings as well as errors.

Oxlint is configured in `.oxlintrc.json` with correctness rules, unused-variable checks
and a ban on explicit `any`. Intentionally unused parameters may use an `_` prefix.
Generated `dist` and `coverage` directories are excluded. Linting does not format code
or replace TypeScript checks.

Oxlint parses TypeScript independently of the installed compiler. It is used because
the current typescript-eslint release does not support this project's TypeScript 7
peer dependency. Installation does not require forced dependency resolution.
