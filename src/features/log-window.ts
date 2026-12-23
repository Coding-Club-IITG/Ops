import { isOpsRange, OPS_RANGE_MILLISECONDS } from "@/lib/ops-constants";
import type { LogsQuery } from "@/types/ops.types";

export function logWindow(
  query: LogsQuery,
  range: string,
  now = new Date(),
): LogsQuery {
  if (!isOpsRange(range)) return query;
  return {
    ...query,
    from: new Date(now.getTime() - OPS_RANGE_MILLISECONDS[range]).toISOString(),
    to: now.toISOString(),
  };
}
