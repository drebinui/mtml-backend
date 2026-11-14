# Logging

Pino writes JSON lines to stdout in every environment. Docker captures this output.
Set `LOG_LEVEL` to `fatal`, `error`, `warn`, `info` (default), `debug`, `trace` or `silent`.
Every entry includes `service`, `appEnv` and a UTC ISO timestamp.

## HTTP requests

Each request receives a server-generated UUID, returned as `X-Request-Id`.
Incoming request IDs are deliberately ignored. Request-scoped logs are available through `req.log`.
Both those logs and the completion event include `requestId`.

Completion events include method, route template, response status and duration in milliseconds.
Unknown routes use `[unmatched]`. Raw URLs, path parameter values, query strings, request bodies
and HTTP headers are not included. Successful responses use `info`, 4xx use `warn` and 5xx use `error`.
The logging middleware runs before JSON parsing so malformed requests are also recorded.

The error middleware attaches errors to the completion event and returns a safe JSON response.
It handles application errors, Zod validation failures, parser errors, unknown routes and
unexpected failures. Exceptions are recorded once. See `ERRORS.md` for the response contract.

## Sensitive data

Structured fields such as passwords, authorization, cookies, tokens, API keys and database
connection URLs are redacted recursively, including arrays and child logger context.
Field matching ignores case, underscores and hyphens. Use plain objects for structured context.
Circular data is marked and excessively deep objects are truncated.

Errors use an allowlist: error type, safe error code and stack frames. Error messages,
causes, SQL and arbitrary provider payloads are omitted because they may contain credentials
or submitted data. Log a fixed, descriptive event message alongside the error.

Do not put user input, credentials, full configuration, provider responses or arbitrary objects
into log messages. Key-based redaction cannot identify secrets embedded in arbitrary strings.
Log only the explicitly selected operational fields needed to investigate an event.

```typescript
req.log.info({ shipmentId }, 'Shipment updated');
req.log.error({ err: error }, 'Shipment update failed');
```

Startup, shutdown, Redis and database command events use the same application logger.
Sentry integration is not part of this stage.
