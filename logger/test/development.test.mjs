import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  createOpsLogger,
  attributesFromMetadata,
  LOG_EVENT_LEVELS,
} from "../dist/index.js";
import { createExpressOpsLogger } from "../dist/express.js";
import { createNextOpsLogger } from "../dist/next.js";

const config = {
  project: "coursehub",
  service: "coursehub-backend",
  ingestionUrl: "https://ops.example/api/ingest/logs/",
  secret: "test-secret",
  enabled: true,
};

function sink(lines) {
  return Object.fromEntries(
    ["debug", "info", "warn", "error"].map((method) => [
      method,
      (value) => lines.push(value),
    ]),
  );
}

test("development and unset environments keep application, HTTP and metric events local", async () => {
  for (const environment of ["development", "test", undefined]) {
    if (environment) process.env.NODE_ENV = environment;
    else delete process.env.NODE_ENV;
    const lines = [];
    let deliveries = 0;
    globalThis.fetch = async () => {
      deliveries++;
      return new Response(null, { status: 202 });
    };
    const { logger, middleware } = createExpressOpsLogger({
      ...config,
      console: sink(lines),
    });
    const response = new EventEmitter();
    response.statusCode = 503;
    middleware(
      { method: "GET", route: { path: "/courses/:id" } },
      response,
      () => {
        logger.warn("Request failed", {
          attributes: { operation: "fetch", retryable: true },
        });
        response.emit("finish");
      },
    );
    logger.metric("course.view");
    const next = createNextOpsLogger({ ...config, console: sink(lines) });
    next.spanProcessor.onEnd({
      attributes: {
        "next.span_type": "BaseServer.handleRequest",
        "next.route": "/api/courses",
        "http.method": "GET",
        "http.status_code": 500,
      },
      spanContext: () => ({ traceId: "a".repeat(32) }),
      duration: [0, 2_000_000],
    });
    await Promise.all([logger.flush(), next.logger.flush()]);
    assert.equal(deliveries, 0);
    assert.match(
      lines[0],
      /WARN \[coursehub-backend\] Request failed .*operation="fetch" retryable=true/,
    );
    assert.match(
      lines[1],
      /ERROR \[coursehub-backend\] GET \/courses\/:id 503 [\d.]+ms/,
    );
    assert.match(lines[2], /GET \/api\/courses 500 2.0ms/);
    assert.doesNotMatch(lines.join(" "), /production|schemaVersion/);
  }
});

test("disabled loggers need no fake credentials and JSON uses the actual environment", () => {
  process.env.NODE_ENV = "development";
  const lines = [];
  const logger = createOpsLogger({
    project: "ccw",
    service: "ccw-web",
    enabled: false,
    console: sink(lines),
    consoleFormat: "json",
  });
  logger.info("Hello");
  assert.equal(JSON.parse(lines[0]).environment, "development");
});

test("metadata mapping keeps the contract allowlist and CCW operation alias", () => {
  assert.deepEqual(
    attributesFromMetadata({
      action: "login",
      attempt: 2,
      retryable: false,
      unrelated: "private",
      dependency: {},
      exitCode: NaN,
    }),
    { operation: "login", attempt: 2, retryable: false },
  );
  assert.equal(
    attributesFromMetadata({ operation: "explicit", action: "ignored" })
      .operation,
    "explicit",
  );
  assert.equal(attributesFromMetadata({ unknown: 42 }), undefined);
});

test("production supports independent HTTP levels, omitted diagnostics and a trailing slash", async () => {
  process.env.NODE_ENV = "production";
  const sent = [],
    lines = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url, event: JSON.parse(init.body) });
    return new Response(null, { status: 202 });
  };
  const { logger, middleware } = createExpressOpsLogger({
    ...config,
    console: sink(lines),
    httpExportLevels: LOG_EVENT_LEVELS,
    captureErrors: false,
  });
  const response = new EventEmitter();
  response.statusCode = 200;
  middleware({ method: "POST", route: { path: "/items" } }, response, () => {
    logger.info("Local");
    logger.error("Failure", { error: new Error("private") });
    response.emit("finish");
  });
  logger.metric("course.view");
  await logger.flush();
  assert.equal(JSON.parse(lines[0]).environment, "production");
  assert.doesNotMatch(JSON.stringify([sent, lines]), /private/);
  assert.equal(sent.length, 3);
  assert.equal(sent[0].event.correlationId, sent[1].event.correlationId);
  assert.equal(sent[1].event.http.statusCode, 200);
  assert.equal(sent[2].url, "https://ops.example/api/ingest/metrics");
});

test("console and exported diagnostics redact credentials before formatting", async () => {
  process.env.NODE_ENV = "production";
  const records = [];
  globalThis.fetch = async (_url, init) => {
    records.push(init.body);
    return new Response(null, { status: 202 });
  };
  const logger = createOpsLogger({ ...config, console: sink(records) });
  logger.error("Failed", {
    error: new Error(
      "Authorization: Bearer test-value\nCookie: first=private1; second=private2\nhttps://user:private3@host/path?foo=private4&access_token=private5",
    ),
  });
  await logger.flush();
  assert.equal(records.length, 2);
  assert.doesNotMatch(records.join(""), /test-value|private[1-5]/);
});
