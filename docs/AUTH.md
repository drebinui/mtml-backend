# Authentication foundation

Password hashing, local administrator bootstrap and `POST /api/v1/auth/login` are implemented.
The first client is a browser: access tokens are returned in JSON, and opaque refresh tokens
are sent through an HttpOnly cookie. Only their SHA-256 hashes are stored in PostgreSQL.
Refresh rotation, logout and `/users/me` are implemented. Public signup creates a new
company and its first company administrator; other roles are provisioned through `/users`.

## Company administrator signup

POST `/api/v1/auth/signup` is public and does not require an existing administrator token.
The only self-registration outcome is a new company with a company administrator (`admin`).
It cannot create `super_admin`, `dispatcher` or `customer` accounts or join an existing company.
Send `Content-Type: application/json`:

```json
{
  "organizationName": "Example Logistics",
  "email": "admin@example.com",
  "password": "your strong initial password",
  "firstName": "Alex",
  "lastName": "Smith"
}
```

All five fields are required. Company names are trimmed and contain 1–255 characters;
first/last names are trimmed and contain 1–100 characters. Email is trimmed/lowercased,
validated and globally unique without case sensitivity (maximum 254 characters).
Passwords use the same 8–128 character, non-whitespace and scrypt rules as user creation;
password whitespace is preserved. Unknown fields, including `role`, `organizationId`, IDs
and password hashes, return 400. Even an explicit `role: "admin"` is not part of this input.
The server assigns both the new organization ID and the literal role `admin`.

The company, administrator and refresh session are saved in one PostgreSQL transaction.
Failure at any stage rolls back all three, including concurrent duplicate-email conflicts.
An existing email returns 409 without leaving a company or issuing cookies. Organization
names are not unique: using an existing name creates a separate company with a new UUID,
never access to the existing company's resources. No migration is needed for signup.

Success returns 201 and the normal login session response plus `data.organization`:

```json
{
  "data": {
    "accessToken": "<access JWT>",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "<user UUID>",
      "organizationId": "<new company UUID>",
      "email": "admin@example.com",
      "firstName": "Alex",
      "lastName": "Smith",
      "role": "admin"
    },
    "organization": {
      "id": "<new company UUID>",
      "name": "Example Logistics",
      "createdAt": "2026-11-15T00:00:00.000Z",
      "updatedAt": "2026-11-15T00:00:00.000Z"
    }
  }
}
```

The HttpOnly refresh cookie uses the same flags and seven-day lifetime as login, with
Secure in DEV/PROD. Responses use `Cache-Control: no-store`; credentials are not logged.
The issued session supports `/users/me`, refresh, logout and Socket.IO authentication.
The new admin can manage their own company's users through `/api/v1/users` but cannot
create global administrators or access other organizations.

Signup has a separate limit of five attempts per IP per minute, including invalid payloads,
duplicates and successful registrations. Further requests return 429 with `Retry-After`.
Like the login limiter, it is in memory per process, resets on restart and uses the direct
peer IP because proxy trust is not enabled. Form input returns 415 and cross-site fetch
metadata returns 403, following the existing same-origin authentication policy.

This increment does not add email verification, company identity verification or invitations.
LOCAL bootstrap remains a separate empty-database provisioning command; signup works after
other companies/users already exist and can never provision the global role.

Login code is organized in three files: `auth.routes.ts` handles HTTP and input validation,
`auth.service.ts` manages sessions, and `auth.repository.ts` queries PostgreSQL.
`middleware/authenticate.ts` authenticates Bearer requests.

## Login

The HTTP server requires `JWT_ACCESS_SECRET`: use a randomly generated secret of at least
32 characters in `.env.local` for LOCAL and injected configuration for DEV/PROD.
For example, generate one using `openssl rand -hex 32` and save it securely in configuration.
Database and bootstrap commands do not require this secret. `JWT_REFRESH_SECRET` is unused:
refresh tokens are random strings rather than JWTs. Never commit real secrets.

Send `Content-Type: application/json` to `POST /api/v1/auth/login`:

```json
{ "email": "admin@example.com", "password": "your-password" }
```

Successful responses use status 200:

```json
{
  "data": {
    "accessToken": "<signed JWT>",
    "tokenType": "Bearer",
    "expiresIn": 900,
    "user": {
      "id": "<user UUID>",
      "organizationId": "<organization UUID>",
      "email": "admin@example.com",
      "firstName": "Local",
      "lastName": "Admin",
      "role": "admin"
    }
  }
}
```

JWTs use HS256, issuer `mtms`, audience `mtms-api`, and a 15-minute expiration. Claims include
`sub` (user ID), `organizationId`, `role`, `sid` (refresh family), `token_use=access` and a unique `jti`.
JWTs are signed using [jsonwebtoken](https://github.com/auth0/node-jsonwebtoken).
The browser should keep the access token in memory and send it as `Authorization: Bearer <token>`
for protected endpoints such as `/users/me`.

The `refresh_token` cookie contains 32 random bytes encoded as base64url. It uses `HttpOnly`,
`SameSite=Strict`, `Path=/api/v1/auth` and a seven-day lifetime. `Secure` is enabled for DEV/PROD;
LOCAL permits HTTP. No Domain is set. Refresh values are absent from JSON responses and logs.
Every login creates an independent family; existing sessions are not revoked by a new login.
Each successful refresh renews the cookie lifetime to seven days.

Email is trimmed and lowercased for a case-insensitive lookup; passwords are preserved exactly.
Login accepts non-empty passwords up to 128 characters; new passwords follow the bootstrap
policy below. Invalid input returns 400. Unknown emails and incorrect passwords return the
same `401 UNAUTHENTICATED` response, with a scrypt derivation performed in both cases.
Database failures return a safe 500 without issuing tokens. Responses use `Cache-Control: no-store`.

Login allows ten attempts per IP per minute, including successful attempts; further requests
return `429 TOO_MANY_REQUESTS` with `Retry-After`. The limiter is in memory per process and resets
on restart. Before scaling horizontally, move it to shared storage or the gateway. Proxy trust
is not enabled; configure trusted proxies explicitly when deploying behind a gateway.

This step supports same-origin browser access, such as a frontend proxying `/api` to the backend.
Form submissions and requests marked `Sec-Fetch-Site: cross-site` are rejected. CORS is not
enabled. A separately hosted browser client will need an explicit origin and CSRF policy.
The endpoint contract is documented in `openapi.yaml`.

## Refresh, logout and current user

| Method | Endpoint | Input | Result |
| --- | --- | --- | --- |
| POST | `/api/v1/auth/refresh` | Refresh cookie, JSON `{}` | New access JWT and refresh cookie; same response shape as login |
| POST | `/api/v1/auth/logout` | Refresh cookie, JSON `{}` | 204; revoke this family and clear its cookie |
| GET | `/api/v1/users/me` | `Authorization: Bearer <access JWT>` | `{ "data": { "user": { ... } } }` |

Refresh and logout require `Content-Type: application/json` and reject cross-site browser requests.
Cookies must contain exactly one well-formed `refresh_token`; missing, malformed or duplicate
cookies return 401. A refresh token in JSON is not accepted.

Refresh revokes the old token and inserts its replacement in one transaction. Reusing a revoked
token revokes the entire family, commits that change, then returns 401 and clears the cookie.
Expired and unknown tokens return 401. Database failures roll back rotation and return 500.
Family-level PostgreSQL transaction advisory locks serialize refresh and logout, including
requests using older tokens. The existing schema needs no migration.

Clients must serialize refresh requests: two simultaneous uses of the same token trigger reuse
detection, leaving the family revoked. Keep rotated token records for reuse detection; do not
delete them while the family remains active. Logout accepts an older token from the same family;
an unknown or already logged-out well-formed token also returns 204. Other sessions stay active.

Authentication validates the JWT signature, HS256 algorithm, issuer, audience, expiration and
required claims. It then reads the current user and checks for an active, unexpired token in
the claimed family. Logout and reuse revocation therefore invalidate access tokens immediately.
Current organization and role come from PostgreSQL; a mismatched organization is rejected.
All session endpoints return `Cache-Control: no-store`.

## Role authorization

Use `requireRoles` after `authenticate` on routes that need role restrictions:

```typescript
router.post('/shipments', authenticate(authService), requireRoles('super_admin', 'admin', 'dispatcher'), createShipment);
```

Roles are checked against the current user loaded from PostgreSQL, not client input or stale JWT
claims. Missing authentication returns 401; a role outside the explicit list returns 403.
An empty list denies every role. `admin` remains company-scoped. `super_admin` has global organization access on resource
endpoints, which explicitly allow that role. The generic middleware still uses explicit allowlists.
Existing authentication endpoints keep their current access rules; `/users/me` allows every
authenticated role. Tenant isolation must also be enforced in resource queries using the
authenticated user's `organizationId`.

## Password storage

Passwords use asynchronous Node.js `crypto.scrypt` with a fresh 16-byte random salt,
`N=131072`, `r=8`, `p=1`, a 64-byte derived key and a 256 MiB memory ceiling.
These parameters follow the [OWASP scrypt guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
Each derivation requires approximately 128 MiB; account for concurrent logins before exposing an endpoint.
Stored hashes use `scrypt$131072$8$1$<salt hex>$<key hex>`.
Verification accepts only this supported format and compares keys with `timingSafeEqual`.

Bootstrap passwords must contain 8–128 characters and at least one non-whitespace character.
Passwords are not trimmed or normalized. Identity fields are trimmed, and emails are lowercased.

## Create the first local administrator

Configure `.env.local`, start local PostgreSQL, and apply migrations with `npm run db:migrate`.
Bootstrap requires `APP_ENV=local`, `NODE_ENV=development`, a loopback database URL,
and empty `organizations` and `users` tables. URL overrides through `host` or `hostaddr`
query parameters are rejected. The command does not start HTTP or Redis connections.

Run this block in Bash. Enter the password at the hidden prompt; it is passed through
stdin rather than a command argument or exported environment variable. Disable shell tracing
before running it if tracing is enabled.

```bash
read -r -s -p 'Administrator password: ' bootstrap_password
printf '\n'
printf '%s' "$bootstrap_password" | npm run auth:bootstrap -- \
  --organization 'MTMS Local' \
  --email 'admin@example.com' \
  --first-name 'Local' \
  --last-name 'Admin'
unset bootstrap_password
```

Zsh users should replace the `read` line with:

```zsh
read -r -s 'bootstrap_password?Administrator password: '
```

Do not supply passwords as literal shell commands, CLI arguments, or committed files.
One terminal LF or CRLF from piped input is removed; all other password whitespace is preserved.
The command rejects interactive stdin so terminal echo cannot expose the password.

Organization and administrator creation runs in a single transaction. Table locks serialize
concurrent bootstrap attempts and block competing writes until the transaction finishes.
An existing organization or user causes failure without modifying existing records.
Bootstrap never resets a password or grants privileges to an existing user. Optional
`--role super_admin` explicitly creates a global administrator in an empty database; the
default remains the company role `admin`. See `USERS.md` for management endpoints and scopes.
Success prints only the new organization and user UUIDs. Failure exits with code 1;
database error details, password hashes and credentials are not printed.

This command is deliberately restricted to LOCAL. Provisioning DEV/PROD users requires
a separate operational workflow.

## Verification

`npm test` covers hashing, password verification, argument handling, local environment guards
and input validation. PostgreSQL bootstrap tests require `TEST_DATABASE_URL` pointing to a
dedicated loopback database whose name ends in `_test` (see `DATABASE.md`). They use a separate
temporary schema and cover successful creation, repeat rejection, transaction rollback,
concurrent attempts and invalid input. The application's local database is not used by tests.
Login HTTP tests verify JWT claims and expiration, cookie flags, validation, authentication
failures, session persistence failure, rate limits and secret-safe logging. A PostgreSQL login
test verifies bootstrap-to-login behavior, case-insensitive lookup and stored refresh hashes.
Session tests also cover rotation, replay revocation, concurrent refresh/logout, rollback on
insert failure, session expiration, user deletion, tenant boundaries and JWT validation.
