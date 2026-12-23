import type { Pm2Metric } from "@/lib/server/metrics/metrics-types";

export function pm2MemoryBytes(process: Pm2Metric): number {
  return process.memoryBytes ?? (process.memoryMb ?? 0) * 1_024 * 1_024;
}

export function summarizePm2(workers: Pm2Metric[], expected: number) {
  const online = workers.filter((worker) => worker.status === "online").length;
  return {
    online,
    down: Math.max(expected, workers.length) - online,
    cpuPercent: workers.reduce((sum, worker) => sum + worker.cpuPercent, 0),
    memoryBytes: workers.reduce(
      (sum, worker) => sum + pm2MemoryBytes(worker),
      0,
    ),
  };
}

// Match counters by PM2 ID
// Legacy clusters have no reliable identity, so wait for a baseline with IDs before reporting deltas
export function maxWorkerRestarts(
  current: Pm2Metric[],
  baseline: Pm2Metric[],
): number | null {
  let max: number | null = null;
  for (const worker of current) {
    const previous =
      worker.pmId !== undefined
        ? baseline.find(
            (item) => item.name === worker.name && item.pmId === worker.pmId,
          )
        : current.length === 1 &&
            baseline.length === 1 &&
            baseline[0].pmId === undefined &&
            baseline[0].name === worker.name
          ? baseline[0]
          : undefined;
    if (previous)
      max = Math.max(max ?? 0, worker.restartCount - previous.restartCount);
  }
  return max;
}
