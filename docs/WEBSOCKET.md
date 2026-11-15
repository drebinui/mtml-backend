# Shipment real-time updates

Socket.IO runs on the same HTTP server and port as REST, using the default `/socket.io`
path. WebSocket and HTTP long-polling transports are supported. A raw WebSocket client
cannot speak the Socket.IO protocol; use a compatible Socket.IO client.

## Connection and authorization

Supply the existing access JWT in the handshake's `auth.accessToken`. Never put a token
in a URL. The server reuses `AuthService.authenticate`: JWT signature, claims, expiry,
current user organization and an active refresh family are checked against PostgreSQL.
Cookies and query-string tokens are not alternative authentication methods.

```typescript
import { io } from 'socket.io-client';

const socket = io({ auth: { accessToken } });

socket.on('connect', async () => {
  const result = await socket.timeout(5000).emitWithAck('shipment:subscribe', { shipmentId });
  if (!result.ok) {
    // Handle result.error.code in the client application.
    return;
  }
  // Fetch current REST data after subscribing, including after reconnecting.
});

socket.on('shipment:updated', ({ shipmentId }) => {
  // Reload this shipment through the authorized REST API.
});

socket.on('connect_error', (error) => {
  // Authentication errors expose a safe error.data.code and error.data.message.
});
```

Browser clients must use the same host and port as the backend. The server rejects
cross-site fetch metadata and Origin headers from other hosts, including WebSocket
handshakes. Requests without Origin (for example, native clients) still require a JWT.
Reverse proxies must preserve Host and support Socket.IO upgrades and polling. Cross-host
browser clients require a separate explicit origin policy before they can be supported.

Connections close when their access JWT expires. After refreshing through REST, update
`socket.auth = { accessToken: newAccessToken }` and call `socket.connect()` if disconnected.
An explicit server disconnect does not automatically reconnect; do not retry a revoked
session indefinitely. Refreshing does not extend the lifetime of an already connected JWT.

Every subscription and outgoing notification rechecks the session. A session revoked by
logout/reuse detection cannot subscribe or receive further updates once revocation is
visible to that check. An idle revoked connection may remain open until JWT expiry;
there is no background session-revocation broadcast in this implementation.

## Client commands

| Event | Payload | Behavior |
| --- | --- | --- |
| `shipment:subscribe` | `{ shipmentId: UUID }` | Authorize and join `shipment:{shipmentId}` |
| `shipment:unsubscribe` | `{ shipmentId: UUID }` | Authenticate and leave the room; repeat calls succeed |

Commands require acknowledgement callbacks; commands without callbacks are ignored.
Unknown fields are rejected. UUIDs are normalized to lowercase. Clients cannot supply
an organization, role, arbitrary room name or mutation through this protocol.

Company-scoped roles can subscribe to shipments owned by their current
organization. Missing and foreign shipments return the same `NOT_FOUND` error, including
for company administrators. Global `super_admin` users may subscribe across organizations;
missing shipments still return `NOT_FOUND`. The current database role is rechecked before
each delivery, so demotion removes access to foreign shipments. A successful reply is `{ ok: true, data: { shipmentId } }`.
A failed reply is `{ ok: false, error: { code, message } }`. Errors use safe messages from
the application's existing error definitions. Database failures fail closed and disconnect
the client; database details and tokens are not included in responses or logs.

## Server notifications

| Event | Trigger | Payload |
| --- | --- | --- |
| `shipment:updated` | Shipment creation or successful PATCH | `{ shipmentId, occurredAt }` |
| `shipment:status_changed` | Actual shipment status transition | `{ shipmentId, occurredAt }` |
| `leg:updated` | Leg creation, successful PATCH or command event | `{ shipmentId, legId, occurredAt }` |
| `leg:status_changed` | Actual leg status transition through PATCH or command | `{ shipmentId, legId, occurredAt }` |

`occurredAt` is the UTC notification time, not the database event time or a version number.
Status changes emit both the general update and the status notification, in that order.
Repeating an existing status in PATCH emits only the general update. Carrier assignment
uses `leg:updated`; durable assignment history remains in the REST event history.
Leg changes do not automatically change shipment status or emit `shipment:updated`.

The service layer publishes only after its database transaction has committed. Rollbacks,
invalid transitions and rejected requests emit nothing. Notifications carry resource IDs
rather than shipment contents. Before each delivery the socket's current session and
shipment access are checked again; organization changes or a missing shipment prevent
delivery. Per-connection queues preserve notification and subscription-command ordering.

## Limits, lifecycle and delivery

Each connection can subscribe to at most 100 shipments and queue at most 100 operations.
Excess subscriptions receive `TOO_MANY_REQUESTS`; an overloaded queue disconnects the client.
The transport's maximum incoming payload is 16 KiB. These per-connection bounds do not
replace gateway-level connection/rate limits for a public deployment.

During shutdown, Socket.IO rejects new work, disconnects clients, clears expiration timers
and finishes pending checks while HTTP requests drain. PostgreSQL and Redis are closed
after that draining phase, under the existing shutdown deadline.

This is a single-instance, best-effort implementation. Delivery failure does not turn a
committed REST mutation into an error. Notifications may be lost on process failure,
disconnect or shutdown. There is no replay, acknowledgement/retry for server notifications,
connection-state recovery, distributed adapter or outbox. After reconnecting, subscribe
again and fetch REST details and event history to recover current state. An initial REST
read before subscribing can miss a concurrent update, so subscribe first and then read.
Clients should coalesce refreshes when multiple notifications refer to the same resource.

Tracking-position updates are deferred until the tracking API exists. See the official
[Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/) for the
transport's default delivery behavior.
