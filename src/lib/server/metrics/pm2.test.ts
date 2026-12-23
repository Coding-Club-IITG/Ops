import { describe, expect, it } from "vitest";
import { maxWorkerRestarts, summarizePm2 } from "@/lib/server/metrics/pm2";
import type { Pm2Metric } from "@/lib/server/metrics/metrics-types";

function worker(
  pmId: number | undefined,
  restartCount = 0,
  status = "online",
): Pm2Metric {
  return {
    name: "coursehub-backend",
    pmId,
    restartCount,
    status,
    cpuPercent: 40,
    memoryBytes: 1024,
    uptimeSeconds: 120,
  };
}
describe("PM2 clusters", () => {
  it("sums resources including legacy memory without clamping CPU", () => {
    expect(
      summarizePm2(
        [
          worker(0),
          worker(1),
          worker(2),
          { ...worker(3), memoryBytes: undefined, memoryMb: 1 },
        ],
        4,
      ),
    ).toEqual({
      online: 4,
      down: 0,
      cpuPercent: 160,
      memoryBytes: 3 * 1024 + 1024 * 1024,
    });
  });
  it("detects non-first unhealthy and missing instances", () => {
    expect(
      summarizePm2([worker(0), worker(1, 0, "errored"), worker(2)], 4),
    ).toMatchObject({ online: 2, down: 2 });
    expect(summarizePm2([], 4).down).toBe(4);
  });
  it("matches IDs across reordering, additions, removals and resets", () => {
    const baseline = [
      worker(0, 8),
      worker(1, 15),
      worker(2, 22),
      worker(3, 30),
    ];
    const now = [worker(2, 1), worker(1, 17), worker(4, 44), worker(0, 9)];
    expect(maxWorkerRestarts(now, baseline)).toBe(2);
    expect(maxWorkerRestarts([worker(2, 1)], baseline)).toBe(0);
    expect(maxWorkerRestarts(now, [])).toBeNull();
    expect(maxWorkerRestarts([worker(9, 8)], baseline)).toBeNull();
  });
  it("does not turn one rolling reload into four restarts of one worker", () => {
    const previous = [0, 1, 2, 3].map((id) => worker(id, 3));
    const next = [0, 1, 2, 3].map((id) => worker(id, 4));
    expect(maxWorkerRestarts(next, previous)).toBe(1);
  });
  it("keeps legacy fork counters but never pairs anonymous cluster workers", () => {
    expect(
      maxWorkerRestarts([worker(undefined, 12)], [worker(undefined, 9)]),
    ).toBe(3);
    expect(
      maxWorkerRestarts(
        [worker(undefined, 12)],
        [worker(undefined, 9), worker(undefined, 99)],
      ),
    ).toBeNull();
  });
});
