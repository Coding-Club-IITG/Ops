import { randomUUID } from "node:crypto";
import {
  LOG_EVENT_ATTRIBUTE_KEYS,
  LOG_EVENT_LEVELS,
  parseMetricEventV1,
  parseLogEventV1,
  type LogEventAttributeKey,
  type LogEventAttributeValue,
  type LogEventLevel,
  type LogEventProject,
  type LogEventService,
  type LogEventV1,
  type MetricDimensionValue,
  type MetricEventV1,
} from "@coding-club-iitg/ops-contract";
import { OPS_LOGGER_INTERNAL, type OpsLoggerInternal } from "./internal.js";

export { LOG_EVENT_LEVELS };

export type OpsLogAttributes = Partial<
  Record<LogEventAttributeKey, LogEventAttributeValue>
>;

export type OpsLogDetails = {
  error?: unknown;
  attributes?: OpsLogAttributes;
  /** Use for jobs and workers. HTTP adapters attach this automatically. */
  correlationId?: string;
};

export type OpsLoggerConfig = {
  project: LogEventProject;
  service: LogEventService;
  metricIngestionUrl?: string;
  consoleFormat?: "pretty" | "json";
  captureErrors?: boolean;
  httpExportLevels?: readonly LogEventLevel[];
  exportLevels?: readonly LogEventLevel[];
  timeoutMs?: number;
  maxInFlight?: number;
  console?: Pick<Console, "debug" | "info" | "warn" | "error">;
  /** Adapter hook. Prefer the Express/Next entrypoints over setting this directly. */
  getCorrelationId?: () => string | undefined;
} & (
  | { enabled: boolean; ingestionUrl: string; secret: string }
  | { enabled: false; ingestionUrl?: string; secret?: string }
);

export type DeliveryStatus = Readonly<{
  pending: number;
  dropped: number;
}>;

export type OpsLogger = {
  debug(message: string, details?: OpsLogDetails): void;
  info(message: string, details?: OpsLogDetails): void;
  warn(message: string, details?: OpsLogDetails): void;
  error(message: string, details?: OpsLogDetails): void;
  fatal(message: string, details?: OpsLogDetails): void;
  metric(
    name: string,
    details?: {
      value?: number;
      dimensions?: Record<string, MetricDimensionValue>;
    },
  ): void;
  flush(): Promise<DeliveryStatus>;
  deliveryStatus(): DeliveryStatus;
};

type Diagnostic = {
  name?: string;
  code?: string;
  message?: string;
  stack?: string;
  cause?: Diagnostic;
};

const DEFAULT_EXPORT_LEVELS = new Set<LogEventLevel>([
  "warn",
  "error",
  "fatal",
]);
const LEVELS = new Set<string>(LOG_EVENT_LEVELS);
const IDENTITY =
  /(?:\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|\b(?:\d{1,3}\.){3}\d{1,3}\b)/gi;
const ABSOLUTE_PATH =
  /(?:\b[A-Za-z]:\\[^\s:)]+|\/(?:home|Users|private|var|tmp|opt|srv|app)\/[^\s:)]+)/g;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

function redactCredentials(text: string): string {
  return text
    .replace(/\b(?:cookie|set-cookie)\b\s*[:=]\s*[^\r\n]+/gi, "[REDACTED]")
    .replace(/\b(?:bearer|basic)\s+[^\s,;]+/gi, "[REDACTED]")
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^@\s/]+@/gi, "$1[REDACTED]@")
    .replace(/([?&][\w.-]+=)[^&\s#]*/g, "$1[REDACTED]")
    .replace(
      /\b(?:authorization|password|passwd|secret|(?:access[-_]?|refresh[-_]?)?token|api[-_]?key|access[-_]?key|session[-_]?id)\b["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;]+)/gi,
      "[REDACTED]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "[REDACTED]",
    );
}

function bounded(value: unknown, max: number, fallback: string): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : String(value);
  } catch {
    text = fallback;
  }
  text = redactCredentials(text)
    .replace(IDENTITY, "[REDACTED]")
    .replace(ABSOLUTE_PATH, "[PATH]");
  text = text.trim();
  return (text || fallback).slice(0, max);
}

function boundedDiagnostic(
  value: unknown,
  max: number,
  fallback: string,
): string {
  let text: string;
  try {
    text = typeof value === "string" ? value : String(value);
  } catch {
    text = fallback;
  }
  text = redactCredentials(text).trim();
  return (text || fallback).slice(0, max);
}

function safeIdentifier(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const result = bounded(value, 128, "unknown");
  return SAFE_ID.test(result) ? result : undefined;
}

function serializeError(
  value: unknown,
  depth = 0,
  seen = new Set<object>(),
): Diagnostic {
  if (depth >= 3) return { name: "CauseDepthExceeded" };
  if (typeof value !== "object" || value === null) {
    return {
      name: "NonError",
      message: boundedDiagnostic(value, 1_024, "Unknown error"),
    };
  }
  if (seen.has(value)) return { name: "CircularCause" };
  seen.add(value);
  const source = value as Record<string, unknown>;
  const diagnostic: Diagnostic = {
    name: boundedDiagnostic(source.name ?? "Error", 128, "Error"),
  };
  if (source.code !== undefined)
    diagnostic.code = boundedDiagnostic(source.code, 128, "unknown");
  if (source.message !== undefined)
    diagnostic.message = boundedDiagnostic(
      source.message,
      1_024,
      "Unknown error",
    );
  if (source.stack !== undefined)
    diagnostic.stack = boundedDiagnostic(
      source.stack,
      8_192,
      "Stack unavailable",
    );
  if (source.cause !== undefined)
    diagnostic.cause = serializeError(source.cause, depth + 1, seen);
  return diagnostic;
}

/** Pick only contract attributes from a producer's existing metadata. */
export function attributesFromMetadata(
  input: unknown,
): OpsLogAttributes | undefined {
  if (!input || typeof input !== "object") return undefined;
  const output: OpsLogAttributes = {};
  const metadata = input as Record<string, unknown>;
  for (const key of LOG_EVENT_ATTRIBUTE_KEYS) {
    const value = metadata[key];
    if (typeof value === "boolean") output[key] = value;
    else if (typeof value === "number" && Number.isFinite(value))
      output[key] = value;
    else if (typeof value === "string") {
      const clean = bounded(value, 256, "unknown");
      output[key] = clean;
    }
  }
  if (output.operation === undefined && typeof metadata.action === "string")
    output.operation = bounded(metadata.action, 256, "unknown");
  return Object.keys(output).length ? output : undefined;
}

function validateUrl(value: string, name: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(name + " must be an absolute HTTP(S) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new TypeError(name + " must be an HTTP(S) URL");
}

function validateConfig(config: OpsLoggerConfig): void {
  if (!config || typeof config !== "object")
    throw new TypeError("Logger config is required");
  if (typeof config.enabled !== "boolean")
    throw new TypeError("enabled must be explicit");
  if (!config.project || !config.service)
    throw new TypeError("project and service are required");
  if (config.enabled && !config.secret)
    throw new TypeError("secret is required");
  if (config.enabled && !config.ingestionUrl)
    throw new TypeError("ingestionUrl is required");
  if (config.ingestionUrl) validateUrl(config.ingestionUrl, "ingestionUrl");
  if (config.metricIngestionUrl)
    validateUrl(config.metricIngestionUrl, "metricIngestionUrl");
  if (
    config.consoleFormat !== undefined &&
    !["pretty", "json"].includes(config.consoleFormat)
  )
    throw new TypeError("Invalid consoleFormat");
  if (
    config.captureErrors !== undefined &&
    typeof config.captureErrors !== "boolean"
  )
    throw new TypeError("captureErrors must be boolean");
  if (config.httpExportLevels?.some((level) => !LEVELS.has(level)))
    throw new TypeError("httpExportLevels contains an invalid level");
  if (config.exportLevels?.some((level) => !LEVELS.has(level)))
    throw new TypeError("exportLevels contains an invalid level");
  if (
    config.timeoutMs !== undefined &&
    (!Number.isFinite(config.timeoutMs) || config.timeoutMs <= 0)
  )
    throw new TypeError("timeoutMs must be positive");
  if (
    config.maxInFlight !== undefined &&
    (!Number.isInteger(config.maxInFlight) || config.maxInFlight <= 0)
  )
    throw new TypeError("maxInFlight must be a positive integer");
  // Contract validation also checks the project/service registry pair
  parseLogEventV1({
    schemaVersion: 1,
    eventId: randomUUID(),
    timestamp: new Date().toISOString(),
    project: config.project,
    service: config.service,
    environment: "production",
    kind: "application",
    level: "info",
    message: "logger-config-check",
  });
}

function prettyLine(event: LogEventV1, diagnostic?: Diagnostic): string {
  const http = event.http;
  const parts = [
    event.timestamp.slice(11, 23) + "Z",
    event.level.toUpperCase(),
    "[" + event.service + "]",
    http
      ? [
          http.method,
          http.route,
          http.statusCode,
          http.durationMs.toFixed(1) + "ms",
        ].join(" ")
      : event.message,
    ...Object.entries(event.attributes ?? {}).map(
      ([key, value]) => key + "=" + JSON.stringify(value),
    ),
  ];
  if (event.correlationId) parts.push("correlationId=" + event.correlationId);
  if (diagnostic) {
    parts.push(
      [diagnostic.name, diagnostic.code, diagnostic.message]
        .filter(Boolean)
        .join(" · "),
    );
  }
  return parts.join(" ").replace(/\p{Cc}/gu, " ");
}

export function createOpsLogger(config: OpsLoggerConfig): OpsLogger {
  validateConfig(config);
  const output = config.console ?? console;
  const environment = process.env.NODE_ENV || "development";
  const production = environment === "production";
  const pretty =
    (config.consoleFormat ?? (production ? "json" : "pretty")) === "pretty";
  const exported = config.exportLevels
    ? new Set(config.exportLevels)
    : DEFAULT_EXPORT_LEVELS;
  const httpExported = config.httpExportLevels
    ? new Set(config.httpExportLevels)
    : exported;
  const timeoutMs = config.timeoutMs ?? 2_000;
  const maxInFlight = config.maxInFlight ?? 8;
  const pending = new Set<Promise<void>>();
  let dropped = 0;
  const metricIngestionUrl =
    config.metricIngestionUrl ??
    (config.ingestionUrl ? siblingMetricUrl(config.ingestionUrl) : undefined);

  const status = (): DeliveryStatus =>
    Object.freeze({ pending: pending.size, dropped });

  function queueDelivery(url: string | undefined, body: unknown): void {
    if (!production || !config.enabled || !url) return;
    if (pending.size >= maxInFlight) {
      dropped += 1;
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const task = fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${config.secret}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
      .then(
        (response) => {
          if (response.status !== 202) dropped += 1;
        },
        () => {
          dropped += 1;
        },
      )
      .finally(() => {
        clearTimeout(timer);
        pending.delete(task);
      });
    pending.add(task);
  }

  function emit(event: LogEventV1, diagnostic?: Diagnostic): void {
    try {
      const method = event.level === "fatal" ? "error" : event.level;
      output[method](
        pretty
          ? prettyLine(event, diagnostic)
          : JSON.stringify({
              ...event,
              environment,
              ...(diagnostic ? { diagnostic } : {}),
            }),
      );
    } catch {
      // A failing local sink must not interrupt delivery
    }
    const levels = event.kind === "http" ? httpExported : exported;
    if (!levels.has(event.level)) return;
    queueDelivery(config.ingestionUrl, {
      ...event,
      ...(diagnostic ? { error: diagnostic } : {}),
    });
  }

  function log(
    level: LogEventLevel,
    message: string,
    details: OpsLogDetails = {},
  ): void {
    try {
      const safeMessage = bounded(message, 2_048, "Log event");
      const diagnostic =
        config.captureErrors === false || details.error === undefined
          ? undefined
          : serializeError(details.error);
      const correlationId =
        safeIdentifier(details.correlationId) ??
        safeIdentifier(config.getCorrelationId?.());
      const attributes = attributesFromMetadata(details.attributes);
      const errorName = diagnostic
        ? safeIdentifier(diagnostic.name)
        : undefined;
      const errorCode = diagnostic
        ? safeIdentifier(diagnostic.code)
        : undefined;
      const event = parseLogEventV1({
        schemaVersion: 1,
        eventId: randomUUID(),
        timestamp: new Date().toISOString(),
        project: config.project,
        service: config.service,
        environment: "production",
        kind: "application",
        level,
        message: safeMessage,
        ...(correlationId ? { correlationId } : {}),
        ...(errorName || errorCode
          ? {
              error: {
                ...(errorName ? { name: errorName } : {}),
                ...(errorCode ? { code: errorCode } : {}),
              },
            }
          : {}),
        ...(attributes ? { attributes } : {}),
      });
      emit(event, diagnostic);
    } catch {
      // Logging is deliberately best effort. Invalid runtime details are dropped.
      dropped += 1;
    }
  }

  const logger: OpsLogger & { [OPS_LOGGER_INTERNAL]: OpsLoggerInternal } = {
    debug: (message, details) => log("debug", message, details),
    info: (message, details) => log("info", message, details),
    warn: (message, details) => log("warn", message, details),
    error: (message, details) => log("error", message, details),
    fatal: (message, details) => log("fatal", message, details),
    metric(name, details = {}) {
      try {
        const event: MetricEventV1 = parseMetricEventV1({
          schemaVersion: 1,
          eventId: randomUUID(),
          timestamp: new Date().toISOString(),
          project: config.project,
          service: config.service,
          name,
          value: details.value ?? 1,
          dimensions: details.dimensions ?? {},
        });
        queueDelivery(metricIngestionUrl, event);
      } catch {
        dropped += 1;
      }
    },
    deliveryStatus: status,
    async flush() {
      await Promise.allSettled([...pending]);
      return status();
    },
    [OPS_LOGGER_INTERNAL]: {
      emitHttp(input) {
        try {
          const event = parseLogEventV1({
            schemaVersion: 1,
            eventId: randomUUID(),
            timestamp: new Date().toISOString(),
            project: config.project,
            service: config.service,
            environment: "production",
            kind: "http",
            level: input.level,
            message: bounded(input.message, 2_048, "HTTP request completed"),
            correlationId: input.correlationId,
            http: {
              method: input.method,
              route: input.route,
              statusCode: input.statusCode,
              durationMs: input.durationMs,
            },
          });
          emit(event);
        } catch {
          dropped += 1;
        }
      },
    },
  };
  return logger;
}

function siblingMetricUrl(logUrl: string): string {
  const url = new URL(logUrl);
  url.pathname = url.pathname.replace(/\/+$/, "");
  url.pathname = url.pathname.endsWith("/logs")
    ? `${url.pathname.slice(0, -4)}metrics`
    : `${url.pathname.replace(/\/$/, "")}/metrics`;
  return url.toString();
}

export type {
  LogEventLevel,
  LogEventProject,
  LogEventService,
  LogEventV1,
  MetricDimensionValue,
  MetricEventV1,
};
