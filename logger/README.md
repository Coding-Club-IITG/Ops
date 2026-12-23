# `@coding-club-iitg/ops-logger`

Canonical, safe logger for Coding Club IITG projects.
Node.js 18+ is required.
The package is ESM and includes TypeScript declarations - plain JavaScript consumers can import it normally.

```ts
import { createOpsLogger } from "@coding-club-iitg/ops-logger";

const logger = createOpsLogger({
  project: "ccw",
  service: "ccw-web",
  ingestionUrl: process.env.OPS_LOG_INGEST_URL!,
  secret: process.env.OPS_LOG_INGEST_SECRET!,
  enabled: process.env.OPS_LOGGING_ENABLED === "true",
});

logger.error("Mess assignment failed", {
  error,
  attributes: {
    operation: "assign-mess",
    dependency: "mongodb",
    retryable: false,
  },
});

logger.metric("course.view", {
  dimensions: { courseCode: "CS101", studentYear: 2 },
});
```

Metrics default to a value of `1`, are delivered to the sibling metrics ingestion endpoint independently of log export levels,
and are not printed to the application console.
Set `metricIngestionUrl` only when the endpoints are not siblings.

## Console and delivery

All levels go to the console. Production uses structured JSON by default.
Development, test and unset `NODE_ENV` use one human-readable line per event.
Set `consoleFormat` to `"json"` or `"pretty"` to override the display format.

```text
10:42:08.121Z WARN [ccw-worker] Retry scheduled attempt=2
10:42:08.142Z INFO [coursehub-backend] GET /courses/:id 200 18.3ms correlationId=req-1
```

`warn`, `error`, and `fatal` are exported by default (set `exportLevels` explicitly to change this).
Delivery has a 2 second default timeout, at most 8 in-flight requests, no retries, and never throws into application code.
Inspect `deliveryStatus()` for pending/dropped counts and `await logger.flush()` during graceful shutdown.

Use `attributesFromMetadata(metadata)` from the root export to pick the allowed scalar attributes from existing server metadata.
It uses a string `action` as the fallback for `operation`. This lets adapters reuse the contract allowlist.
Set `captureErrors: false` when error objects could contain submitted data.
This omits error details from both local output and delivery.

Only contract attributes are accepted.
Do not put request bodies, headers, query values, raw URLs, cookies, IP addresses, user agents, uploads, or identity data in messages or attributes.
Worker/job correlation remains explicit through `details.correlationId`.

## Express

```ts
import { LOG_EVENT_LEVELS } from "@coding-club-iitg/ops-logger";
import { createExpressOpsLogger } from "@coding-club-iitg/ops-logger/express";

const { logger, middleware } = createExpressOpsLogger({
  ...config,
  httpExportLevels: LOG_EVENT_LEVELS,
  captureErrors: false,
});
app.use(middleware);
```

Use the returned `logger` for application events to share correlation, delivery limits and one flush with the middleware.
`httpExportLevels` defaults to `exportLevels`. Include `info` for complete request rates and latency statistics.

The middleware generates a UUID locally for every request, uses `AsyncLocalStorage`, and emits one completion event.
It ignores inbound correlation headers and raw URLs.
Register it after Express has resolved route templates if you want matched templates; unmatched requests use the fixed `unmatched` fallback.

## Next.js

Next.js 16 with OpenTelemetry 2.x is the initially supported combination.
Install `@opentelemetry/api` and `@opentelemetry/sdk-trace-base`, then register the returned processor with the Node SDK:

```ts
import { createNextOpsLogger } from "@coding-club-iitg/ops-logger/next";
const { logger, spanProcessor } = createNextOpsLogger(config);
```

Only completed `/api` request spans with allow-listed scalar attributes are mapped.
Application logs use the active trace ID.
Full spans and framework request objects are never serialized.
