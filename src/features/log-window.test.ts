import { expect, it } from "vitest";
import { logWindow } from "@/features/log-window";

it("advances relative searches on refresh while keeping custom bounds", () => {
  const query = { q: "timeout" };
  const first = logWindow(query, "1h", new Date("2026-09-02T12:00:00Z"));
  const next = new Date("2026-09-02T12:05:00Z");
  expect(logWindow(query, "1h", next)).toEqual({
    q: "timeout",
    from: "2026-09-02T11:05:00.000Z",
    to: next.toISOString(),
  });
  expect(logWindow(first, "custom", next)).toEqual(first);
});
