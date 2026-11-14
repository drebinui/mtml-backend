# PostgreSQL and Knex

Local PostgreSQL runs through Docker Compose and is exposed on `127.0.0.1:5433`.
Copy the database settings from `.env.example` into `.env.local` as needed.
Process environment variables override file values.

## Connection settings

- `DB_POOL_MIN` / `DB_POOL_MAX`: minimum and maximum connections per process (defaults: 0 / 10).
- `DB_CONNECTION_TIMEOUT_MS`: connection establishment timeout (default: 5000).
- `DB_ACQUIRE_TIMEOUT_MS`: maximum wait for a pooled connection (default: 10000).
- `DB_IDLE_TIMEOUT_MS`: idle pool connection lifetime (default: 30000).
- `DB_STATEMENT_TIMEOUT_MS`: PostgreSQL statement timeout (default: 15000).
- `DB_IDLE_TRANSACTION_TIMEOUT_MS`: PostgreSQL idle transaction timeout (default: 30000).

All timeout values must be positive integer milliseconds. The pool minimum cannot exceed its maximum.
Pool limits apply per backend process; account for all instances when configuring PostgreSQL.
The server checks connectivity before accepting HTTP requests. It does not run migrations automatically.

## Commands

```bash
npm run db:check
npm run db:make -- create_organizations
npm run db:status
npm run db:migrate
```

`db:make` creates a TypeScript migration in `src/database/migrations` without connecting to PostgreSQL.
Implement its `up` and `down` functions before applying it. Never edit an applied migration.

`db:status` and `db:migrate` build the project and run compiled JavaScript migrations
from `dist/database/migrations`. Migration history consistently uses `.js` filenames.
Knex manages transactions and migration locking using its metadata tables.
Status inspection can create the metadata tables even when there are no migrations.
There are no business migrations at this stage.

For a prebuilt DEV/PROD image, run `node dist/database/cli.js latest` as a separate deployment step.
Use the target environment's configuration. Production changes require explicit approval.
There is no automatic rollback command.

## Tests

`npm test` runs unit tests; database integration tests are skipped unless
`TEST_DATABASE_URL` is supplied. Provision a dedicated local database ending in `_test`
and run:

```bash
TEST_DATABASE_URL=postgresql://USER:PASSWORD@127.0.0.1:5433/mtms_foundation_test npm test
```

Integration tests verify connectivity, session timeouts, query cancellation and migration metadata.
They must never target DEV, PROD or the application's local database.
