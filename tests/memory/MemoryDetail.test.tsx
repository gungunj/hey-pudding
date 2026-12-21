import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { MemoryDetail } from "@desktop/memory/MemoryDetail";
import type { Detail } from "@agent-runtime/memory/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@desktop/chat/session", () => ({
  useSession: (selector: (state: unknown) => unknown) =>
    selector({
      chats: [
        {
          id: 0,
          draft: "",
          turns: [
            { question: "我通常自驾", answer: "好的" },
            { question: "把旅行推迟一周", answer: "已改期" },
          ],
        },
      ],
    }),
}));

it("renders scope, confirmation status, plan note, timeline diffs, undo, and source jump", () => {
  const detail: Detail = {
    memory: {
      id: "trip:0:0",
      scope_id: "personal",
      semantic_key: "trip",
      title: "Coast",
      body: "周末去海边",
      kind: "event",
      confirmation: "confirmed",
      status: "active",
      visibility: "private",
      version: 2,
      event: {
        start_date: "2099-05-09",
        end_date: "2099-05-10",
        zone: "Asia/Shanghai",
        route_open: true,
        note: "这次坐高铁",
      },
    },
    evidence: [
      {
        source_id: "s1",
        kind: "turn",
        native_key: "0:0",
        revision: "r1",
        locator: { role: "user" },
      },
    ],
    history: [
      {
        seq: 5,
        action: "reschedule",
        caller_id: "host",
        versions: { "trip:0:0": 2 },
        before: {
          event: {
            start_date: "2099-05-02",
            end_date: "2099-05-03",
            zone: "Asia/Shanghai",
          },
        },
        after: {
          event: {
            start_date: "2099-05-09",
            end_date: "2099-05-10",
            zone: "Asia/Shanghai",
            note: "这次坐高铁",
          },
        },
        turn_key: "0:1",
        undoable: true,
        created_at: 1700000000000,
      },
    ],
  };

  const html = renderToStaticMarkup(
    <MemoryDetail
      detail={detail}
      scopeLabel="Personal"
      autoEdit={false}
      disabled={false}
      save={vi.fn()}
      select={vi.fn()}
      jump={vi.fn()}
      openNote={vi.fn()}
    />,
  );

  for (const expected of [
    "Personal",
    "claimConfirmed",
    "tripPlanNote",
    "这次坐高铁",
    "2099-05-02 – 2099-05-03",
    "2099-05-09 – 2099-05-10",
    "memoryAction_reschedule",
    "把旅行推迟一周",
    "claimUndo",
    "forgetMemory",
  ]) {
    expect(html).toContain(expected);
  }
});
