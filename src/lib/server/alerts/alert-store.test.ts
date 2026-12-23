import { expect, it, vi } from "vitest";
import { listAlerts } from "@/lib/server/alerts/alert-store";

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("@/lib/server/postgres", () => ({
  getPostgresPool: () => ({ query }),
}));

it("restricts both alert rows and counts and skips sensitive mute data for viewers", async () => {
  query.mockResolvedValue({ rows: [] });
  const filters = {
    limit: 50,
    offset: 0,
    ruleKey: "security_sudo_escalation",
  } as const;
  const response = await listAlerts(filters, "viewer");
  expect(query).toHaveBeenCalledTimes(2);
  for (const [sql] of query.mock.calls)
    expect(sql).toContain("rule_key NOT LIKE 'security%'");
  expect(response.mutes).toEqual([]);
  query.mockClear();
  await listAlerts(filters, "admin");
  expect(query).toHaveBeenCalledTimes(4);
  for (const [sql] of query.mock.calls)
    expect(sql).not.toContain("rule_key NOT LIKE");
});
