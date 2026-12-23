import { afterEach, expect, it, vi } from "vitest";
import { getRuntimeConfig } from "@/lib/server/env";

afterEach(() => vi.unstubAllEnvs());

it("never caches incomplete production credentials", () => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PHASE", undefined);
  vi.stubEnv("BASE_URL", "http://localhost:3005");
  vi.stubEnv("SECURITY_INGEST_SECRET", undefined);
  expect(() => getRuntimeConfig()).toThrow(/SECURITY_INGEST_SECRET/);
  expect(() => getRuntimeConfig()).toThrow(/SECURITY_INGEST_SECRET/);
});
