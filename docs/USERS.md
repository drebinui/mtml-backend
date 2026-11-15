# User administration and administrator scopes

The application has four roles:

| Role | Scope | User management |
| --- | --- | --- |
| `super_admin` | Every organization | Create/list users in any organization, including other global administrators |
| `admin` | Own organization | Create/list own-company users with roles admin, dispatcher or customer |
| `dispatcher` | Own organization | No management access |
| `customer` | Own organization | No management access |

Existing `admin` accounts remain company administrators. The new migration only extends
the permitted role values; it does not promote existing accounts. JWT claims accept the
new role, but authorization uses the current database role on every authenticated request.
Revoked sessions and deleted users are rejected for every role.

## Create a user

POST `/api/v1/users` requires a Bearer access token from `admin` or `super_admin`:

```json
{
  "organizationId": "<organization UUID>",
  "email": "dispatcher@example.com",
  "password": "initial password provided securely",
  "firstName": "Alex",
  "lastName": "Smith",
  "role": "dispatcher"
}
```

`organizationId` is optional and defaults to the administrator's associated organization.
Company administrators may specify only their own organization (foreign IDs return 403).
Only a global administrator can create a user with role `super_admin`. All other fields
are required. Names are trimmed and limited to 100 characters. Email is trimmed/lowercased,
valid, at most 254 characters and globally unique without case sensitivity. Passwords contain
8–128 characters and at least one non-whitespace character; whitespace is preserved exactly.
Unknown fields and client-supplied IDs, timestamps or password hashes return 400.

The password is hashed with the existing asynchronous scrypt implementation. Organization
existence is checked under a key-share lock and the insert runs in a transaction. Missing
organizations return 404 and email conflicts return 409, including concurrent duplicates.
Responses use 201 with `{ data: { user } }`. The public user has `id`, `organizationId`,
`email`, `firstName`, `lastName`, `role`, `createdAt` and `updatedAt` (UTC ISO timestamps).
Password hashes and submitted passwords are not returned or logged.

Users can log in immediately using the existing login endpoint. There is no invitation,
email delivery or forced first-login password change in this increment.
The administrator must communicate the initial password securely outside this API.
Public `/auth/signup` creates a new company and its first `admin` only; it cannot register
users in an existing company or select a role. See `AUTH.md` for that separate flow.

## List users

GET `/api/v1/users` permits `admin` and `super_admin`. Company administrators see only their
company's users and totals. Global administrators see all organizations by default.

| Query | Meaning |
| --- | --- |
| `page` | Positive integer, default 1, maximum 1000000 |
| `pageSize` | Positive integer, default 20, maximum 100 |
| `organizationId` | Global admins may select any organization; company admins may select only their own |
| `role` | Exact role filter |
| `email` | Exact case-insensitive email filter, trimmed/lowercased |

Filters are combined. Unknown or repeated parameters return 400. Rows are ordered by
`createdAt DESC, id DESC`. Rows and totals are read from one repeatable-read snapshot.
Response: `{ data: { users, pagination: { page, pageSize, total, totalPages } } }`.
Both management endpoints return `Cache-Control: no-store`; user lists are not cached in Redis.
GET `/users/me` remains available to every authenticated role and retains its existing response.

## Global resource access

`super_admin` can read and operate on shipments and legs from every company, including event
history and Socket.IO subscriptions. Existing lifecycle and ownership-integrity rules still apply:
locations and carriers assigned to a shipment must be shared or owned by that shipment's company.
Changing a shipment's owner through PATCH is not permitted. Mutation events retain the resource's
actual owner even when the global administrator belongs to a different associated organization.

For GET `/shipments`, `/carriers` and `/locations`, global administrators see all organizations
by default and can supply `organizationId` to select one. Selected carrier/location lists include
shared records. For POST to these collections, only `super_admin` may supply `organizationId`;
omitting it creates in the administrator's associated organization. Other roles retain the prior
strict schemas and tenant isolation. Shared reference creation is still outside these endpoints.

Global reference lists bypass Redis caching. Organization-selected lists reuse the normal scoped
cache, and creation invalidates the target company's cache. No global results are stored in a
company cache. Permission decisions are based on the current database role, including after demotion.

## Provisioning the first global administrator

Apply migrations before running the application. In a new, empty LOCAL database the existing
bootstrap command accepts `--role super_admin`; without it the command still creates an `admin`.
Use the password-via-stdin workflow in `AUTH.md`. All existing LOCAL/environment/empty-database
guards apply. For example, add `--role super_admin` to the documented bootstrap invocation.

The migration does not convert an existing administrator into a global administrator. Bootstrap
does not grant roles to existing users, and the management API has no role-update endpoint.
Promoting an existing LOCAL/DEV/PROD account requires a separate, explicitly authorized operational
change. No real account is promoted automatically as part of application startup or migrations.
