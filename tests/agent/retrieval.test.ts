import { it, expect } from "vitest";
import {
  queryFor,
  rankWiki,
  tripMatch,
  skipLookup,
} from "../../src/agent/retrieval";
const records = [
  {
    source: "a",
    model: "test",
    entries: ["年假", "请假流程", "工资", "Art"].map((title) => ({
      title,
      summary: "部门规定",
      quote: "source",
    })),
  },
];
it("handles comparison, topic changes and a short follow-up", () => {
  expect(
    rankWiki(queryFor("对比年假与请假流程"), records, [])
      .map((r) => r.title)
      .sort(),
  ).toEqual(["年假", "请假流程"]);
  const prior = {
    question: "年假",
    answer: "ok",
    references: [{ kind: "wiki" as const, title: "年假", version: null }],
  };
  expect(rankWiki(queryFor("那具体呢？", prior), records, [])[0].title).toBe(
    "年假",
  );
  expect(
    rankWiki(queryFor("那工资呢？", prior), records, []).map((r) => r.title),
  ).toEqual(["工资"]);
  expect(
    rankWiki(queryFor("start a different topic", prior), records, []),
  ).toEqual([]);
});
it("selects evidence near a match in the latest revision", () => {
  const [hit] = rankWiki(
    queryFor("How do I book the blue shuttle bus?"),
    records,
    [
      {
        page: "art",
        version: 2,
        created: 0,
        body: "a ".repeat(3000) + "blue shuttle bus",
      },
    ],
  );
  expect(hit.version).toBe(2);
  expect(hit.excerpt).toContain("blue shuttle bus");
  expect(hit.excerpt.length).toBeLessThan(1400);
});
it("does not add trips to unrelated questions or retrieve on opt-out", () => {
  const trip = {
    confirmed: true,
    start: "2099-01-01",
    end: "2099-01-02",
    zone: "UTC",
    source: { chat: 0, step: 0 },
    routeOpen: true,
  };
  expect(tripMatch(queryFor("写一段代码"), trip)).toBeUndefined();
  expect(
    tripMatch(queryFor("规划我的行程"), { ...trip, confirmed: false }),
  ).toBeUndefined();
  expect(skipLookup("不要参考知识库，帮我规划行程")).toBe(true);
});
