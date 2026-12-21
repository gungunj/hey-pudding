import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ReviewPair } from "@desktop/memory/ReviewPair";
import type { Detail } from "@agent-runtime/memory/client";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, args?: { client: string }) => args?.client ?? key,
  }),
}));

vi.mock("@desktop/chat/session", () => ({
  useSession: (selector: (state: unknown) => unknown) =>
    selector({ chats: [] }),
}));

it("shows the existing agent source, conflicting schedules and review choices", () => {
  const candidate: Detail["memory"] = {
    id: "new",
    scope_id: "personal",
    title: "Atlas",
    body: "Submit Atlas",
    kind: "event",
    status: "active",
    confirmation: "pending",
    visibility: "private",
    version: 1,
    event: { due_date: "2099-02-02" },
  };
  const html = renderToStaticMarkup(
    <ReviewPair
      candidate={candidate}
      disabled={false}
      resolve={vi.fn()}
      related={{
        memory: {
          ...candidate,
          id: "old",
          confirmation: "confirmed",
          event: { due_date: "2099-02-01" },
        },
        reason: "conflict",
        evidence: [
          {
            kind: "agent",
            native_key: "Test Agent",
            revision: "1",
            source_id: "a",
            locator: {},
          },
        ],
      }}
    />,
  );
  for (const label of [
    "Test Agent",
    "2099-02-01",
    "2099-02-02",
    "reviewConflict",
    "reviewAcceptNew",
    "reviewMerge",
    "reviewSeparate",
    "reviewIgnore",
  ])
    expect(html).toContain(label);
});
