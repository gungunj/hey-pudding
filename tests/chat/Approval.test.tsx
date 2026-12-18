import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi } from "vitest";
import { Approval } from "@desktop/chat/Approval";

vi.mock("@agent-runtime/pi/turn", () => ({
  generate: vi.fn(),
  stop: vi.fn(),
  submitModel: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count?: number; host?: string }) =>
      key + (options?.host ?? options?.count ?? ""),
  }),
}));

it("renders readable inline approval with the actual history, without a serialized model request", () => {
  const html = renderToStaticMarkup(
    <Approval
      onCancel={() => {}}
      run={{
        id: "test",
        chatId: 0,
        controller: new AbortController(),
        question: "Draft a plan",
        answer: "",
        model: "sample",
        references: [
          {
            kind: "memory",
            category: "decision",
            id: "private-local-id",
            excerpt: "Use blue",
          },
          {
            kind: "wiki",
            title: "Atlas",
            version: 2,
            excerpt: "Follow the coast",
          },
        ],
        preview: {
          local: false,
          id: "test",
          destination: "https://example.org/v1/chat/completions",
          request: {
            messages: [
              { role: "system", content: "Help the user" },
              { role: "user", content: "First question" },
              { role: "assistant", content: "First reply" },
              {
                role: "user",
                content: '{"question":"Draft a plan","references":[]}',
              },
            ],
          },
        },
      }}
    />,
  );
  for (const text of [
    "reviewexample.org",
    "reviewHistory1",
    "<details",
    "Help the user",
    "First question",
    "First reply",
    "Draft a plan",
    "Use blue",
    "Atlas v2",
    "Follow the coast",
    "reviewWithout",
    "cancel",
    "approve",
  ])
    expect(html).toContain(text);
  expect(html).not.toMatch(
    /<dialog|<pre|private-local-id|&quot;question|&quot;messages|&quot;references/,
  );
});
