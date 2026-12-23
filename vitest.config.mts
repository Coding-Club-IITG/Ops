import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "@contract": path.resolve(import.meta.dirname, "contract"),
    },
  },
  test: {
    env: {
      OPS_MONITORING: JSON.stringify([
        { process: "ccw-web" },
        { process: "ccw-worker" },
        { process: "coursehub-backend", instances: 4 },
        { process: "coursehub-jobs" },
        { process: "ops-web" },
        { process: "ops-worker" },
      ]),
    },
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
