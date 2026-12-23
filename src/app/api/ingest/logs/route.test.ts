import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/ingest/logs/route";
import fixture from "@contract/fixtures/valid/ccw-application.json";

const { xAdd } = vi.hoisted(() => ({ xAdd: vi.fn() }));
vi.mock("@/lib/server/env", () => ({
  getRuntimeConfig: () => ({
    LOG_INGEST_SECRET: "test-log-ingestion-secret-123456",
    LOG_STREAM_KEY: "ops:logs:test",
  }),
}));
vi.mock("@/lib/server/redis", () => ({
  getWebRedis: async () => ({ xAdd }),
}));

function request(event: unknown) {
  return new Request("http://ops.test/api/ingest/logs", {
    method: "POST",
    headers: { authorization: "Bearer test-log-ingestion-secret-123456" },
    body: JSON.stringify(event),
  });
}

describe("log ingestion", () => {
  beforeEach(() => xAdd.mockReset().mockResolvedValue("1-0"));

  it("distinguishes a rejected contract from an unavailable stream", async () => {
    expect(
      (await POST(request({ ...fixture, service: "unregistered" }))).status,
    ).toBe(400);
    expect(xAdd).not.toHaveBeenCalled();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      xAdd.mockRejectedValueOnce(new TypeError("stream unavailable"));
      expect((await POST(request(fixture))).status).toBe(503);
    } finally {
      error.mockRestore();
    }
  });

  it("continues accepting registered services outside active monitoring", async () => {
    const event = { ...fixture, project: "habit", service: "hab-gateway" };
    expect((await POST(request(event))).status).toBe(202);
    expect(JSON.parse(xAdd.mock.calls[0][2].event).event).toMatchObject(event);
  });
});
