# Authentication foundation

The first step provides password hashing and a local bootstrap command. Public registration
and authentication endpoints are not implemented yet. Token transport will be selected before
implementing login. The planned access token is JWT; refresh tokens will be random strings
with only their SHA-256 hashes stored in PostgreSQL.

## Password storage

Passwords use asynchronous Node.js `crypto.scrypt` with a fresh 16-byte random salt,
`N=131072`, `r=8`, `p=1`, a 64-byte derived key and a 256 MiB memory ceiling.
These parameters follow the [OWASP scrypt guidance](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html).
Each derivation requires approximately 128 MiB; account for concurrent logins before exposing an endpoint.
Stored hashes use `scrypt$131072$8$1$<salt hex>$<key hex>`.
Verification accepts only this supported format and compares keys with `timingSafeEqual`.

Bootstrap passwords must contain 15–128 characters and at least one non-whitespace character.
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
Bootstrap never resets a password or grants privileges to an existing user.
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
