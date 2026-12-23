import { describe, expect, it } from "vitest";
import { isRegisteredProjectService } from "@contract/project-registry";
import { parseMonitoring } from "@/lib/server/monitoring";

describe("Ops deployment", () => {
  it("keeps HABit valid on the wire while it is offline", () => {
    const config = parseMonitoring(process.env.OPS_MONITORING);
    expect(isRegisteredProjectService("habit", "hab-api-v2")).toBe(true);
    expect(config.services).not.toContain("hab-api-v2");
    expect(config.processes.has("hab-api-v2")).toBe(false);
    expect(config.processes.get("coursehub-backend")?.instances).toEqual(4);
    expect(config.processes.has("coursehub-jobs")).toBe(true);
    expect(config.services).not.toContain("coursehub-jobs");
  });
  it("supports re-enabling, aliasing, log-only and process-only targets", () => {
    const config = parseMonitoring(
      JSON.stringify([
        { service: "hab-api-v2", process: "api", instances: 2 },
        { service: "ccw-web", process: null },
        { process: "jobs" },
      ]),
    );
    expect(config.services).toEqual(["hab-api-v2", "ccw-web"]);
    expect(config.processTargets).toEqual(["hab-api-v2", "jobs"]);
    expect(config.processes.get("api")).toEqual({
      name: "api",
      target: "hab-api-v2",
      instances: 2,
    });
    expect(parseMonitoring("[]").definitions).toEqual([]);
    expect(parseMonitoring().definitions).toEqual([]);
  });
  it.each(
    [
      [{}],
      [{ service: "unregistered" }],
      [{ process: "host" }],
      [{ process: "api", instances: 0 }],
      [{ process: "job" }, { process: "job" }],
      [{ service: "ccw-web", process: "api" }, { process: "api" }],
      [{ service: "ccw-web", process: null, instances: 1 }],
      [{ service: "ccw-web", enabled: true }],
    ].map((entries) => [JSON.stringify(entries)]),
  )("rejects invalid configuration %s", (value) => {
    expect(() => parseMonitoring(value)).toThrow();
  });
});
