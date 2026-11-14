# API errors

HTTP errors share this JSON structure in LOCAL, DEV and PROD:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Resource not found",
    "requestId": "6f341381-36ef-46fd-9135-18128e4dc9c5"
  }
}
```

The request ID matches `X-Request-Id` and the Pino completion event.
Clients should branch on `code`, not on the human-readable `message`.

| HTTP status | Code | Purpose |
|---|---|---|
| 400 | `INVALID_REQUEST` | Invalid request framing or malformed route parameters |
| 400 | `INVALID_JSON` | Malformed JSON body |
| 400 | `VALIDATION_ERROR` | Zod request validation failure |
| 401 | `UNAUTHENTICATED` | Authentication required |
| 403 | `FORBIDDEN` | Access denied |
| 404 | `NOT_FOUND` | Resource or route not found |
| 409 | `CONFLICT` | Resource conflict |
| 413 | `PAYLOAD_TOO_LARGE` | JSON body exceeds the parser limit |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | Unsupported body encoding or charset |
| 422 | `BUSINESS_RULE_VIOLATION` | Domain rule prevents the operation |
| 500 | `INTERNAL_SERVER_ERROR` | Unexpected exception |
| 502 | `EXTERNAL_SERVICE_ERROR` | External provider failure |
| 503 | `SERVICE_UNAVAILABLE` | Application is not ready to serve requests |

These categories establish the error contract; they do not implement authentication,
business rules or provider integrations.

## Throwing application errors

```typescript
import { AppError } from '../errors/app-error';

throw new AppError('NOT_FOUND');
// Preserve an internal cause without exposing it to clients:
throw new AppError('EXTERNAL_SERVICE_ERROR', { cause: providerError });
```

Public status codes and messages come from the definitions in `src/errors/app-error.ts`.
Raw exception `status`, `message`, `details`, stack traces, database errors and provider
payloads are not passed through to clients. Add reviewed public codes and fixed messages
to the definitions when a module needs a more specific error.

## Validation

Throwing a Zod error returns `VALIDATION_ERROR` with a `details` array of issue `path`
and `code`. Input values and Zod/custom refinement messages are excluded.

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed",
    "requestId": "6f341381-36ef-46fd-9135-18128e4dc9c5",
    "details": [{ "path": ["email"], "code": "invalid_format" }]
  }
}
```

## Middleware ordering

Mount request logging, body parsing and routes first, then `notFound`, then `errorHandler`.
Express 5 forwards synchronous exceptions and rejected route promises to the error handler.
Unknown paths and methods without handlers return JSON 404 regardless of `Accept`.
HEAD responses follow HTTP semantics and contain no body.

Errors are attached to the HTTP completion event for one log entry: 4xx at `warn`, 5xx at `error`.
If headers have already been sent, the response is terminated instead of attempting another JSON
response; the failure is still recorded. See `LOGGING.md` for redaction behavior.
