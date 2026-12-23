import { expect, it, vi } from "vitest";
import { collectAlertConditions } from "@/lib/server/alerts/alert-engine";
import { DEFAULT_ALERT_RULES } from "@/lib/server/alerts/alert-types";
import { alertRuleInputSchema } from "@/lib/server/alerts/alert-rules";

const { latest, baseline, query } = vi.hoisted(() => ({
  latest: vi.fn(),
  baseline: vi.fn(),
  query: vi.fn(),
}));
vi.mock("@/lib/server/postgres", () => ({
  getPostgresPool: () => ({ query }),
}));
vi.mock("@/lib/server/metrics/metrics-store", () => ({
  getLatestMetricSnapshot: latest,
  getPm2RestartBaseline: baseline,
}));

const service = "coursehub-backend";
const now = new Date("2026-10-01T00:05:00Z");
const snapshot = {
  measuredAt: now,
  cpu: { usagePercent: 20 },
  memory: {},
  disk: {},
  pm2: [
    { name: service, pmId: 0, status: "online", restartCount: 10 },
    { name: service, pmId: 9, status: "online", restartCount: 3 },
    { name: service, pmId: 2, status: "stopped", restartCount: 5 },
    { name: "coursehub-jobs", pmId: 5, status: "online", restartCount: 3 },
  ],
};

it("evaluates active targets, including non-first and missing workers", async () => {
  query.mockImplementation(async (sql: string, params: string[]) => ({
    rows: sql.includes("ops.alert_rules")
      ? DEFAULT_ALERT_RULES.map((rule) => ({ ...rule, updatedAt: now }))
      : params && !sql.includes("DISTINCT ON")
        ? [
            {
              service: params[0],
              errorWindowHttpCount: 0,
              latencyWindowHttpCount: 0,
              http5xxCount: 0,
              applicationErrors: 0,
              latencyP95Ms: null,
            },
          ]
        : [],
  }));
  latest.mockResolvedValue(snapshot);
  baseline.mockImplementation(async (name: string) =>
    name === service
      ? [
          { name, pmId: 9, restartCount: 0 },
          { name, pmId: 0, restartCount: 10 },
        ]
      : [],
  );
  const items = (await collectAlertConditions(now)).map(
    ({ condition }) => condition,
  );
  expect(items).not.toContainEqual(
    expect.objectContaining({ target: expect.stringMatching(/^hab-/) }),
  );
  expect(items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        ruleKey: "pm2_process_down",
        target: service,
        active: true,
        value: 2,
      }),
      expect.objectContaining({
        ruleKey: "pm2_restart_loop",
        target: service,
        active: true,
        value: 3,
      }),
      expect.objectContaining({
        ruleKey: "pm2_process_down",
        target: "coursehub-jobs",
        active: false,
      }),
    ]),
  );
  expect(
    items.filter(({ target }) => target === "coursehub-jobs"),
  ).toHaveLength(2);
  for (const sample of [
    { ...snapshot, pm2Available: false },
    { ...snapshot, measuredAt: new Date(0) },
  ]) {
    latest.mockResolvedValue(sample);
    expect(
      (await collectAlertConditions(now)).some(({ rule }) =>
        rule.ruleKey.startsWith("pm2_"),
      ),
    ).toBe(false);
  }
});

it("limits process-only overrides to PM2 rules", () => {
  const target = "coursehub-jobs";
  const pm2 = DEFAULT_ALERT_RULES.find(
    (rule) => rule.ruleKey === "pm2_process_down",
  );
  expect(alertRuleInputSchema.safeParse({ ...pm2, target }).success).toBe(true);
  expect(
    alertRuleInputSchema.safeParse({ ...pm2, target, ruleKey: "http_5xx_rate" })
      .success,
  ).toBe(false);
  expect(
    alertRuleInputSchema.safeParse({ ...pm2, target: "hab-gateway" }).success,
  ).toBe(false);
});
