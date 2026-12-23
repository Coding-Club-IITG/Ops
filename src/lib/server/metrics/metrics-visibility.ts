import { monitoring } from "@/lib/server/monitoring";
import { pm2MemoryBytes } from "@/lib/server/metrics/pm2";
import type { MetricSnapshot } from "@/lib/server/metrics/metrics-types";

type ViewerMetricSnapshot = Omit<
  MetricSnapshot,
  "topProcesses" | "disk" | "network"
> & {
  disk: Omit<MetricSnapshot["disk"], "partitions">;
  network: Omit<MetricSnapshot["network"], "interfaces">;
};

export function metricSnapshotForRole(
  snapshot: MetricSnapshot,
  role: "admin",
): MetricSnapshot;
export function metricSnapshotForRole(
  snapshot: MetricSnapshot,
  role: "viewer",
): ViewerMetricSnapshot;
export function metricSnapshotForRole(
  snapshot: MetricSnapshot,
  role: "viewer" | "admin",
): MetricSnapshot | ViewerMetricSnapshot;
export function metricSnapshotForRole(
  snapshot: MetricSnapshot,
  role: "viewer" | "admin",
): MetricSnapshot | ViewerMetricSnapshot {
  const pm2 = visibleProcesses(snapshot.pm2);
  if (role === "admin") return { ...snapshot, pm2 };
  const { partitions: _partitions, ...disk } = snapshot.disk;
  const { interfaces: _interfaces, ...network } = snapshot.network;
  const { topProcesses: _topProcesses, ...publicSnapshot } = snapshot;
  return { ...publicSnapshot, disk, network, pm2 };
}

export function visibleProcesses(workers: MetricSnapshot["pm2"]) {
  return workers
    .filter(({ name }) => monitoring.processes.has(name))
    .map((worker) => {
      const { memoryMb: _legacy, ...process } = worker;
      return { ...process, memoryBytes: pm2MemoryBytes(worker) };
    });
}
