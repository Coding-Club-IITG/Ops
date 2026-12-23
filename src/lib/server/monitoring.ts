import { z } from "zod";
import {
  type LogEventService,
  LOG_EVENT_SERVICES,
  LOG_EVENT_SERVICE_DEFINITIONS,
} from "@contract/project-registry";

const deployment = z.array(
  z
    .object({
      service: z.enum(LOG_EVENT_SERVICES).nullable().optional(),
      process: z
        .string()
        .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/)
        .nullable()
        .optional(),
      instances: z.number().int().positive().optional(),
    })
    .strict(),
);

export type MonitoredProcess = {
  name: string;
  target: string;
  instances: number;
};

export function parseMonitoring(input?: string) {
  const entries = deployment.parse(
    input === undefined ? [] : JSON.parse(input),
  );
  const targets = new Set<string>();
  const processes = new Map<string, MonitoredProcess>();
  const services: LogEventService[] = [];
  for (const entry of entries) {
    // Same-name bindings are a convenience
    const name = entry.process === undefined ? entry.service : entry.process;
    const service =
      entry.service === undefined
        ? LOG_EVENT_SERVICES.find((id) => id === name)
        : entry.service;
    const target = service ?? name;
    if (
      !target ||
      target === "host" ||
      targets.has(target) ||
      (!name && entry.instances)
    )
      throw new Error("Invalid or duplicate OPS_MONITORING target");
    targets.add(target);
    if (service) services.push(service);
    if (name) {
      if (processes.has(name))
        throw new Error("Duplicate OPS_MONITORING process");
      processes.set(name, { name, target, instances: entry.instances ?? 1 });
    }
  }
  return {
    services,
    definitions: LOG_EVENT_SERVICE_DEFINITIONS.filter(({ service }) =>
      services.includes(service),
    ),
    processes,
    processTargets: Array.from(processes.values(), ({ target }) => target),
  };
}

export const monitoring = parseMonitoring(process.env.OPS_MONITORING);
