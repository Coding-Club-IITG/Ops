import { monitoring } from "@/lib/server/monitoring";
import { InfrastructureView } from "@/features/infrastructure-view";

export default function InfrastructurePage() {
  return (
    <InfrastructureView processes={Array.from(monitoring.processes.values())} />
  );
}
