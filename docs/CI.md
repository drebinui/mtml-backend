# Continuous integration

`.github/workflows/ci.yml` runs on every push to `main`, including merges into that branch.
Pushes to other branches and pull request events do not trigger this workflow.

The Ubuntu runner uses Node.js 24, matching the Dockerfile, and executes these steps:

1. Install locked dependencies with `npm ci`.
2. Run `npm run lint`.
3. Run `npm run typecheck` for application and test sources.
4. Run `npm test` with `TEST_DATABASE_URL` and `TEST_REDIS_URL` set to temporary PostgreSQL 18 and Redis 8 services.
5. Run `npm run build`.
6. Build the Dockerfile's `runtime` target for `linux/amd64` as `mtms-backend:ci`,
   with OCI source-repository and commit labels.
7. Authenticate to GHCR using the built-in `GITHUB_TOKEN` and publish that same image
   as `ghcr.io/<lowercase-owner>/<lowercase-repository>:sha-<full-commit-sha>`.
8. Publish the same image as `:dev` for the server's `sudo mtms-deploy` command, then
   write the immutable digest reference to the workflow run summary.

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
Publication only runs after all checks and the image build succeed. It tags and pushes
the existing image without rebuilding it. After pushing, Buildx reads the manifest digest
directly from GHCR; local image `RepoDigests` are not used because they may not contain
the pushed reference with the runner's image store. The digest must be a valid SHA-256
before the `dev` channel is updated. There is no `latest` tag or automatic deployment.
Workflow concurrency serializes publication for each branch; the `dev` tag means the most
recently published checked image. The server resolves it to a digest before deploying.
The SHA tag identifies the source commit; tags can be replaced on a rerun, so deployment
must use the digest from that specific run's summary. This image targets an x86_64 VPS;
ARM hosts require a separate reviewed platform change.

## GHCR access and first publication

The publishing job requests `contents: read` and `packages: write`. The workflow uses
the automatically provided `GITHUB_TOKEN`; no personal publisher token, server SSH key,
DEV password or other repository secret is required. Credentials are passed via standard
input and the job logs out even after failure.

Push the reviewed configuration to `main` to trigger CI. After a successful run, use
`sudo mtms-deploy` on the configured DEV server. The run's **Summary** also provides
`BACKEND_IMAGE=ghcr.io/...@sha256:...` for initial setup and manual recovery. The VPS only needs an expiring personal access
token (classic) with `read:packages` and access to the package for private pulls.
See [`DEPLOYMENT.md`](DEPLOYMENT.md) for login and deployment commands.

New GHCR packages are private by default. Verify the package remains private under
the owner/organization's **Packages** settings, particularly if that name already existed.
Do not change visibility to public to resolve permission problems. If publishing fails
with a permission error, check organization package creation policies and the package's
Actions access: this repository must be allowed to write to the package. The source label
links newly published images to the repository; an existing package may need access
configured manually.

See [GitHub's publication guide](https://docs.github.com/en/actions/tutorials/publish-packages/publish-docker-images)
and [GHCR authentication and permissions](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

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
