import { useMemo, useRef, useState } from "react";
import {
  ArrowUp,
  BookOpen,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Eye,
  FileCode2,
  FileText,
  GitBranch,
  House,
  Image as ImageIcon,
  Layers,
  Paperclip,
  Pin,
  Plus,
  RotateCcw,
  Shield,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Markdown } from "../shared/Markdown";
import { Changes } from "../notes/NoteDialog";
import { PuddingAvatar, type PuddingState } from "../companion/PuddingAvatar";
import { MemoryGraph, type GraphEdge, type GraphNode } from "./MemoryGraph";
import {
  INITIAL_JOBS,
  INITIAL_MEMORIES,
  INITIAL_OBSERVATION_SOURCES,
  INITIAL_SESSIONS,
  INITIAL_SOURCES,
  INITIAL_TOOLS,
  INITIAL_WIKI,
  type AgentMessage,
  type ChatSession,
  type MemoryEvent,
  type ObservationClue,
  type ObservationSource,
  type ScheduledJob,
  type SourceItem,
  type ToolConnection,
  type WikiDoc,
} from "./data";
import "./prototype.css";

type NavKey = "home" | "agent" | "wiki" | "memory" | "capabilities";

export function PrototypeApp() {
  const [nav, setNav] = useState<NavKey>("home");
  const [sessions, setSessions] = useState<ChatSession[]>(() =>
    structuredClone(INITIAL_SESSIONS),
  );
  const [activeSessionId, setActiveSessionId] = useState<string>("sess-coast");
  const activeSession =
    sessions.find((s) => s.id === activeSessionId) ?? sessions[0];
  const messages = activeSession.messages;

  function setMessages(updater: (prev: AgentMessage[]) => AgentMessage[]) {
    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? { ...s, messages: updater(s.messages), updatedAt: "刚刚" }
          : s,
      ),
    );
  }

  function createNewSession() {
    const id = `sess-${Date.now()}`;
    const next: ChatSession = {
      id,
      title: "新对话",
      updatedAt: "刚刚",
      messages: [],
    };
    setSessions((prev) => [next, ...prev]);
    setActiveSessionId(id);
    setNav("agent");
    setDrawerDocId(null);
    setDrawerDraftText(null);
    notify("已开启新对话（共享全局记忆与本地 Wiki）");
  }

  function openSession(id: string) {
    setActiveSessionId(id);
    const target = sessions.find((s) => s.id === id);
    if (target?.messages.length) {
      setFocusedMsgId(target.messages[target.messages.length - 1].id);
    }
    setNav("agent");
  }
  const [docs, setDocs] = useState<WikiDoc[]>(() =>
    structuredClone(INITIAL_WIKI),
  );
  const [sources, setSources] = useState<SourceItem[]>(() =>
    structuredClone(INITIAL_SOURCES),
  );
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [memories, setMemories] = useState<MemoryEvent[]>(() =>
    structuredClone(INITIAL_MEMORIES),
  );
  const [obsSources, setObsSources] = useState<ObservationSource[]>(() =>
    structuredClone(INITIAL_OBSERVATION_SOURCES),
  );
  const [clues, setClues] = useState<ObservationClue[]>([]);
  const [tools, setTools] = useState<ToolConnection[]>(() =>
    structuredClone(INITIAL_TOOLS),
  );
  const [jobs, setJobs] = useState<ScheduledJob[]>(() =>
    structuredClone(INITIAL_JOBS),
  );

  // Interactive UI states
  const [whyOpen, setWhyOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [attachment, setAttachment] = useState<{
    name: string;
    kind: "image" | "pdf" | "code";
  } | null>(null);
  const [expandedTraces, setExpandedTraces] = useState<Record<string, boolean>>({
    "msg-2": true,
    "msg-4": true,
  });
  const [drawerDocId, setDrawerDocId] = useState<string | null>(null);
  const [drawerDraftText, setDrawerDraftText] = useState<{
    title: string;
    content: string;
    targetDocId?: string;
  } | null>(null);
  const [selectedWikiId, setSelectedWikiId] = useState<string>("doc-coast");
  const [wikiEditMode, setWikiEditMode] = useState(false);
  const [selectedMemoryId, setSelectedMemoryId] = useState<string>("mem-coast");
  const [selectedGraphNodeId, setSelectedGraphNodeId] = useState<string>("mem-coast");
  const [memoryViewMode, setMemoryViewMode] = useState<"list" | "graph">("graph");
  const [focusedMsgId, setFocusedMsgId] = useState<string>("msg-2");
  const [showMemorySide, setShowMemorySide] = useState<boolean>(true);
  const [writingPulse, setWritingPulse] = useState(false);
  const [petVisible, setPetVisible] = useState(false);
  const [recentOpen, setRecentOpen] = useState(true);
  const [petOpen, setPetOpen] = useState(true);
  const [petInput, setPetInput] = useState("");
  const [toast, setToast] = useState<string | null>(null);

  const streamRef = useRef<HTMLDivElement>(null);

  function notify(msg: string) {
    setToast(msg);
    window.setTimeout(() => {
      setToast((prev) => (prev === msg ? null : prev));
    }, 2800);
  }

  // Derive real-time Pudding SVG state across ALL sessions
  const allSessionMessages = useMemo(
    () =>
      sessions.flatMap((s) =>
        s.messages.map((m) => ({ sessionId: s.id, sessionTitle: s.title, msg: m })),
      ),
    [sessions],
  );
  const runningApproval = useMemo(
    () =>
      allSessionMessages.find((x) => x.msg.approval?.status === "running")?.msg
        .approval,
    [allSessionMessages],
  );
  const pendingApprovals = useMemo(
    () =>
      allSessionMessages.filter((x) => x.msg.approval?.status === "pending"),
    [allSessionMessages],
  );
  const activeMemories = useMemo(
    () => memories.filter((m) => !m.forgotten),
    [memories],
  );
  const primaryMemory = useMemo(
    () => activeMemories.find((m) => m.pinned) ?? activeMemories[0],
    [activeMemories],
  );

  const puddingState: PuddingState = useMemo(() => {
    if (runningApproval) return "working";
    if (writingPulse) return "writing";
    if (pendingApprovals.length > 0 || clues.length > 0) return "waiting";
    if (primaryMemory?.kind === "trip") return "trip";
    if (primaryMemory?.kind === "study") return "study";
    return "idle";
  }, [runningApproval, writingPulse, pendingApprovals.length, clues.length, primaryMemory]);

  const statusText = useMemo(() => {
    if (runningApproval) return `后台运行中 · ${runningApproval.target}`;
    if (writingPulse) return "正在整理知识库…";
    if (pendingApprovals.length > 0 || clues.length > 0) {
      const total = pendingApprovals.length + clues.length;
      return `有 ${total} 项等你确认`;
    }
    if (primaryMemory?.kind === "trip") {
      return `看地图中 · ${primaryMemory.title}（${primaryMemory.countdown}）`;
    }
    if (primaryMemory?.kind === "study") {
      return `陪你复习 · ${primaryMemory.title}（${primaryMemory.countdown}）`;
    }
    return "日常待机中";
  }, [runningApproval, writingPulse, pendingApprovals.length, clues.length, primaryMemory]);

  function scrollStream() {
    requestAnimationFrame(() => {
      streamRef.current?.scrollTo({
        top: streamRef.current.scrollHeight,
        behavior: "smooth",
      });
    });
  }

  function handleApprove(msgId: string) {
    const targetMsg = messages.find((m) => m.id === msgId);
    const apr = targetMsg?.approval;
    if (!apr) return;

    if (apr.kind === "wiki_write" && apr.wikiDocId && apr.after) {
      setWritingPulse(true);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.approval
            ? { ...m, approval: { ...m.approval, status: "approved" } }
            : m,
        ),
      );
      setDocs((prev) =>
        prev.map((d) =>
          d.id === apr.wikiDocId
            ? {
                ...d,
                previousContent: d.content,
                content: `${d.content.trimEnd()}\n\n${apr.after}\n`,
                updatedAt: "刚刚",
              }
            : d,
        ),
      );
      notify(`已写入 ${apr.target}`);
      window.setTimeout(() => setWritingPulse(false), 1800);
      return;
    }

    if (apr.kind === "delegate_codex") {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.approval
            ? { ...m, approval: { ...m.approval, status: "running" } }
            : m,
        ),
      );
      setJobs((prev) => [
        {
          id: `job-codex-${Date.now()}`,
          title: `Codex：${apr.summary.slice(0, 18)}…`,
          cadence: "外部 Agent 后台任务",
          status: "running",
          lastRun: "执行中",
        },
        ...prev,
      ]);
      notify("已委派 Codex 在后台执行，你可以继续做别的事");

      window.setTimeout(() => {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId && m.approval
              ? { ...m, approval: { ...m.approval, status: "completed" } }
              : m,
          ),
        );
        setJobs((prev) =>
          prev.map((j) =>
            j.status === "running"
              ? { ...j, status: "done", lastRun: "刚刚完成 · 草稿待审阅" }
              : j,
          ),
        );
        notify("Codex 已完成，带回结果草稿等你审阅");
      }, 2400);
      return;
    }

    if (apr.kind === "schedule_reminder") {
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msgId && m.approval
            ? { ...m, approval: { ...m.approval, status: "approved" } }
            : m,
        ),
      );
      setJobs((prev) => [
        {
          id: `job-rem-${Date.now()}`,
          title: apr.title,
          cadence: apr.reminderTime || "定时跟进",
          status: "active",
          lastRun: "已排期",
        },
        ...prev,
      ]);
      notify("已添加到后台定时跟进");
    }
  }

  function handleReject(msgId: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === msgId && m.approval
          ? { ...m, approval: { ...m.approval, status: "rejected" } }
          : m,
      ),
    );
    notify("已取消操作，未做任何写入或外发");
  }

  function submitAgentPrompt(customText?: string, customAttach?: typeof attachment) {
    const text = (customText ?? draft).trim();
    const file = customAttach !== undefined ? customAttach : attachment;
    if (!text && !file) return;

    const now = new Date();
    const timeStr = `${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes(),
    ).padStart(2, "0")}`;
    const userId = `u-${Date.now()}`;
    const botId = `a-${Date.now() + 1}`;

    const userMsg: AgentMessage = {
      id: userId,
      role: "user",
      time: timeStr,
      text: text || `请帮我处理这个文件：${file?.name}`,
      attachment: file ?? undefined,
    };

    const lower = text.toLowerCase();
    let botMsg: AgentMessage;

    if (file?.kind === "image" || lower.includes("报错") || lower.includes("codex")) {
      botMsg = {
        id: botId,
        role: "assistant",
        time: timeStr,
        steps: [
          {
            id: "st-1",
            label: "解析多模态输入",
            detail: file ? `已识别 ${file.name} 中的堆栈错误` : "提取代码报错上下文",
            status: "done",
          },
          {
            id: "st-2",
            label: "匹配项目知识库",
            detail: "关联《任务列表接口重构》",
            status: "done",
          },
          {
            id: "st-3",
            label: "准备委派外部工具",
            detail: "Codex CLI（只读定位修复方案）",
            status: "done",
          },
        ],
        text: "我已从上下文里定位到分页游标越界的报错点。是否交给 **Codex** 生成一份最小修复补丁和回归用例？",
        approval: {
          id: `apr-${Date.now()}`,
          kind: "delegate_codex",
          title: "委派 Codex 排查并起草修复方案",
          target: "Codex CLI（工作区只读）",
          scope: "仅发送报错摘录，返回结果作为草稿审阅",
          summary: "定位游标分页越界原因，输出最小改动 diff 与单元测试。",
          status: "pending",
          wikiDocId: "doc-api",
          payloadPreview: `输入：${file ? file.name : text}\n任务：定位空列表最后一页 cursor 解码报错，返回最小补丁草稿。`,
          resultDraft: `### Codex 排查草稿\n\n- **根因**：\`cursor\` 为空字符串时未走首页分支，导致 \`base64\` 解码抛错。\n- **建议改动**：在 \`listTasks()\` 入口增加 \`if (!cursor)\` 守卫并补充 2 条边界单测。`,
        },
      };
    } else if (lower.includes("昨天") || lower.includes("没定")) {
      botMsg = {
        id: botId,
        role: "assistant",
        time: timeStr,
        steps: [
          { id: "st-1", label: "跨会话检索全局记忆", detail: "命中「周末海边出游（12/19–20）」", status: "done" },
          { id: "st-2", label: "读取布丁本地 Wiki", detail: "周末海边路线 · 往返高铁待定", status: "done" },
        ],
        text: "虽然这是一个新对话，但我还记着昨天聊的 **周末海边出游（12 月 19–20 日）**：\n- 目前 **往返高铁班次** 和 **周六下午步行路线** 还没敲定。\n- 右侧「本轮记忆联动」已自动关联到《周末海边路线》，不用重新交代背景。",
        memoryNotice: {
          label: "跨会话唤醒记忆：周末海边出游（12/19–20）",
          memoryId: "mem-coast",
        },
      };
    } else if (lower.includes("提醒") || lower.includes("定时") || lower.includes("考前")) {
      botMsg = {
        id: botId,
        role: "assistant",
        time: timeStr,
        steps: [
          { id: "st-1", label: "读取日程记忆", detail: "概率论考试（12 月 18 日）", status: "done" },
          { id: "st-2", label: "拟定后台提醒规则", detail: "考前一天晚 20:00 轻提示", status: "done" },
        ],
        text: "我为你拟好了一条后台定时跟进规则，到点只在桌面伙伴轻轻提示，不抢焦点：",
        approval: {
          id: `apr-${Date.now()}`,
          kind: "schedule_reminder",
          title: "考前晚间错题复盘提醒",
          target: "本地后台调度器",
          scope: "仅桌面轻提示一次，可随时关闭",
          summary: "12 月 17 日 20:00 提醒复盘《概率论错题本》中的条件概率题。",
          reminderTime: "12 月 17 日 20:00 · 单次",
          status: "pending",
        },
      };
    } else {
      setWritingPulse(true);
      setDocs((prev) =>
        prev.map((d) =>
          d.id === "doc-coast"
            ? {
                ...d,
                previousContent: d.content,
                content: `${d.content.trimEnd()}\n\n## 新增记录\n- ${text}\n`,
                updatedAt: "刚刚",
              }
            : d,
        ),
      );
      window.setTimeout(() => setWritingPulse(false), 1400);
      botMsg = {
        id: botId,
        role: "assistant",
        time: timeStr,
        steps: [
          { id: "st-1", label: "检索本地记忆与参考资料", detail: "匹配活跃主题「周末海边」", status: "done" },
          { id: "st-2", label: "自动更新布丁本地 Wiki", detail: "已追加至《周末海边路线》（原文件只读）", status: "done" },
        ],
        text: `明白了，关于「${text}」我已直接帮你记下来并补充进了布丁本地 Wiki。如不需要可以随时一键撤销。`,
        memoryNotice: {
          label: `已自动记入记忆：${text.slice(0, 22)}`,
          memoryId: "mem-coast",
        },
        autoWikiUpdate: {
          docId: "doc-coast",
          docTitle: "周末海边路线",
          summary: `已自动追加至布丁本地 Wiki（未改动原始文件）`,
        },
      };
    }

    setSessions((prev) =>
      prev.map((s) =>
        s.id === activeSession.id
          ? {
              ...s,
              title: s.title === "新对话" ? text.slice(0, 14) : s.title,
              updatedAt: timeStr,
              messages: [...s.messages, userMsg, botMsg],
            }
          : s,
      ),
    );
    setExpandedTraces((prev) => ({ ...prev, [botId]: true }));
    setFocusedMsgId(botId);
    if (customText === undefined) setDraft("");
    if (customAttach === undefined) setAttachment(null);
    setNav("agent");
    scrollStream();
  }

  function toggleObservation(id: string) {
    setObsSources((prev) => {
      const next = prev.map((o) =>
        o.id === id ? { ...o, enabled: !o.enabled } : o,
      );
      const toggled = next.find((o) => o.id === id);
      if (toggled && !toggled.enabled) {
        // Revoking consent clears queued clues immediately
        setClues((c) => c.filter((item) => item.sourceName !== toggled.name));
        notify(`已撤销「${toggled.name}」授权，并清空未处理线索`);
      } else if (toggled) {
        notify(`已授权「${toggled.name}」，仅在本地聚合线索`);
      }
      return next;
    });
  }

  function simulateClue() {
    const enabled = obsSources.find((o) => o.enabled);
    if (!enabled) {
      notify("请先在上方开启至少一项桌面感知授权");
      return;
    }
    setClues([
      {
        id: `clue-${Date.now()}`,
        sourceName: enabled.name,
        text: "刚才你在看东海岸 12 月 19 日的高铁车次，要把班次备选归入「周末海边出游」吗？",
        actionLabel: "归入计划",
        targetMemoryId: "mem-coast",
      },
    ]);
    notify("捕获到 1 条待确认线索，布丁已在小屋举手提醒");
  }

  function adoptWikiSuggestion(docId: string, sugId: string) {
    setWritingPulse(true);
    setDocs((prev) =>
      prev.map((d) => {
        if (d.id !== docId) return d;
        const sug = d.suggestions.find((s) => s.id === sugId);
        if (!sug) return d;
        return {
          ...d,
          previousContent: d.content,
          content: `${d.content.trimEnd()}\n\n## 已采纳补充\n- ${sug.text}\n`,
          suggestions: d.suggestions.filter((s) => s.id !== sugId),
          updatedAt: "刚刚",
        };
      }),
    );
    notify("已将模型建议写入正式文档");
    window.setTimeout(() => setWritingPulse(false), 1500);
  }

  const selectedDoc = docs.find((d) => d.id === selectedWikiId) ?? docs[0];
  const selectedMemory =
    memories.find((m) => m.id === selectedMemoryId) ?? memories[0];
  const drawerDoc = drawerDocId ? docs.find((d) => d.id === drawerDocId) : null;

  // Dynamic Memory Relation Graph (Full view for Memory page)
  const coastMem = memories.find((m) => m.id === "mem-coast");
  const probMem = memories.find((m) => m.id === "mem-prob");

  const fullGraphNodes: GraphNode[] = useMemo(
    () => [
      {
        id: "mem-coast",
        label: "周末海边出游",
        sub: coastMem?.forgotten ? "已忘记" : coastMem?.dateLabel,
        kind: "event",
        x: 210,
        y: 135,
        linkedMemoryId: "mem-coast",
        linkedDocId: "doc-coast",
        sourceQuote: coastMem?.sourceQuote,
        forgotten: coastMem?.forgotten,
      },
      {
        id: "doc-coast",
        label: "海边路线笔记",
        sub: "Obsidian",
        kind: "note",
        x: 92,
        y: 62,
        linkedDocId: "doc-coast",
      },
      {
        id: "chat-coast",
        label: "昨天 21:10 原话",
        kind: "chat",
        x: 84,
        y: 215,
        sourceQuote: coastMem?.sourceQuote,
      },
      {
        id: "sug-train",
        label: "高铁早/午班",
        sub: "建议",
        kind: "suggestion",
        x: 210,
        y: 275,
        linkedDocId: "doc-coast",
      },
      {
        id: "mem-prob",
        label: "概率论考试",
        sub: probMem?.forgotten ? "已忘记" : probMem?.dateLabel,
        kind: "event",
        x: 470,
        y: 135,
        linkedMemoryId: "mem-prob",
        linkedDocId: "doc-prob",
        sourceQuote: probMem?.sourceQuote,
        forgotten: probMem?.forgotten,
      },
      {
        id: "doc-prob",
        label: "概率论错题本",
        sub: "本地笔记",
        kind: "note",
        x: 590,
        y: 62,
        linkedDocId: "doc-prob",
      },
      {
        id: "concept-cond",
        label: "条件概率",
        sub: "核心概念",
        kind: "concept",
        x: 590,
        y: 215,
        linkedDocId: "doc-prob",
      },
      {
        id: "doc-api",
        label: "接口重构笔记",
        sub: "Obsidian",
        kind: "note",
        x: 360,
        y: 325,
        linkedDocId: "doc-api",
      },
      {
        id: "task-codex",
        label: "Codex 改造单",
        sub: "外部委派",
        kind: "task",
        x: 530,
        y: 325,
        linkedDocId: "doc-api",
      },
    ],
    [coastMem, probMem],
  );

  const fullGraphEdges: GraphEdge[] = useMemo(() => {
    const list: GraphEdge[] = [];
    if (!coastMem?.forgotten) {
      list.push(
        { id: "e1", from: "mem-coast", to: "doc-coast", relation: "沉淀文档" },
        { id: "e2", from: "mem-coast", to: "chat-coast", relation: "来源原话" },
        { id: "e3", from: "mem-coast", to: "sug-train", relation: "待定方案", dashed: true },
      );
    }
    if (!probMem?.forgotten) {
      list.push(
        { id: "e4", from: "mem-prob", to: "doc-prob", relation: "复习资料" },
        { id: "e5", from: "mem-prob", to: "concept-cond", relation: "薄弱点" },
      );
    }
    if (!coastMem?.forgotten && !probMem?.forgotten) {
      list.push({
        id: "e-cross",
        from: "mem-prob",
        to: "mem-coast",
        relation: "次日考后放松",
        crossTopic: true,
      });
    }
    list.push(
      { id: "e6", from: "doc-prob", to: "concept-cond", relation: "双链" },
      { id: "e7", from: "doc-api", to: "task-codex", relation: "委派执行" },
    );
    return list;
  }, [coastMem?.forgotten, probMem?.forgotten]);

  // Compact graph for Agent Workspace right panel (shifts focus smoothly by clicked/latest turn)
  const focusedMessage =
    messages.find((m) => m.id === focusedMsgId) ?? messages[messages.length - 1];

  const workspaceFocus = useMemo(() => {
    const text = (focusedMessage?.text ?? "") + (focusedMessage?.approval?.title ?? "");
    if (text.includes("Codex") || text.includes("重构") || text.includes("报错")) {
      return {
        topicLabel: "任务列表接口重构",
        activeIds: ["w-api", "w-codex"],
        citations: [
          {
            title: "Obsidian · Pudding/任务列表接口重构.md",
            excerpt: "列表查询缺少分页游标，状态筛选与排序逻辑耦合在单个 SQL 里。",
          },
        ],
      };
    }
    if (text.includes("概率") || text.includes("考前") || text.includes("提醒")) {
      return {
        topicLabel: "概率论考试（12/18）",
        activeIds: ["w-prob", "w-prob-note"],
        citations: [
          {
            title: "昨天 20:05 · 概率论复习原话",
            excerpt: "周五就考概率论了，这几天帮我盯着条件概率的错题。",
          },
        ],
      };
    }
    return {
      topicLabel: "周末海边出游（12/19–20）",
      activeIds: ["w-coast", "w-coast-note"],
      citations: [
        {
          title: "昨天 21:10 · 周末海边原话",
          excerpt: "周末想去海边放松一下，日期定在周六周日，但路线还没想好。",
        },
        {
          title: "Obsidian · Pudding/周末海边路线.md",
          excerpt: "已确认日期 12 月 19–20 日，往返高铁班次仍待定。",
        },
      ],
    };
  }, [focusedMessage]);

  const compactNodes: GraphNode[] = useMemo(
    () => [
      { id: "w-coast", label: "周末海边", kind: "event", x: 105, y: 66, linkedDocId: "doc-coast", forgotten: coastMem?.forgotten },
      { id: "w-coast-note", label: "路线笔记", kind: "note", x: 265, y: 66, linkedDocId: "doc-coast" },
      { id: "w-prob", label: "概率考试", kind: "event", x: 105, y: 150, linkedDocId: "doc-prob", forgotten: probMem?.forgotten },
      { id: "w-prob-note", label: "错题本", kind: "note", x: 265, y: 150, linkedDocId: "doc-prob" },
      { id: "w-api", label: "接口重构", kind: "note", x: 105, y: 222, linkedDocId: "doc-api" },
      { id: "w-codex", label: "Codex", kind: "task", x: 265, y: 222, linkedDocId: "doc-api" },
    ],
    [coastMem?.forgotten, probMem?.forgotten],
  );

  const compactEdges: GraphEdge[] = useMemo(
    () => [
      ...(coastMem?.forgotten ? [] : [{ id: "ce1", from: "w-coast", to: "w-coast-note", relation: "关联笔记" }]),
      ...(probMem?.forgotten ? [] : [{ id: "ce2", from: "w-prob", to: "w-prob-note", relation: "复习资料" }]),
      ...(!coastMem?.forgotten && !probMem?.forgotten
        ? [{ id: "ce-cross", from: "w-prob", to: "w-coast", relation: "次日衔接", crossTopic: true }]
        : []),
      { id: "ce3", from: "w-api", to: "w-codex", relation: "委派执行" },
    ],
    [coastMem?.forgotten, probMem?.forgotten],
  );

  const selectedGraphNode =
    fullGraphNodes.find((n) => n.id === selectedGraphNodeId) ?? fullGraphNodes[0];

  const connectedNeighbors = useMemo(() => {
    return fullGraphEdges
      .filter((e) => e.from === selectedGraphNode.id || e.to === selectedGraphNode.id)
      .map((e) => {
        const otherId = e.from === selectedGraphNode.id ? e.to : e.from;
        const other = fullGraphNodes.find((n) => n.id === otherId);
        return other ? { edge: e, node: other } : null;
      })
      .filter((x): x is { edge: GraphEdge; node: GraphNode } => !!x);
  }, [fullGraphEdges, fullGraphNodes, selectedGraphNode.id]);

  return (
    <div className="pa-shell">
      {/* Minimal macOS Left Sidebar */}
      <aside className="pa-sidebar">
        <div className="pa-brand">
          <PuddingAvatar state={puddingState} size={36} />
          <div className="pa-brand-meta">
            <span className="pa-brand-name">Pudding</span>
            <span className="pa-brand-status" title={statusText}>
              {statusText}
            </span>
          </div>
        </div>

        <nav className="pa-nav" style={{ flex: "none" }}>
          <button
            className={`pa-nav-item ${nav === "home" ? "active" : ""}`}
            onClick={() => setNav("home")}
          >
            <span className="pa-nav-left">
              <House />
              <span>小屋</span>
            </span>
            {clues.length > 0 && <span className="pa-nav-count">{clues.length}</span>}
          </button>

          <button
            className={`pa-nav-item ${nav === "wiki" ? "active" : ""}`}
            onClick={() => setNav("wiki")}
          >
            <span className="pa-nav-left">
              <BookOpen />
              <span>知识库</span>
            </span>
          </button>

          <button
            className={`pa-nav-item ${nav === "memory" ? "active" : ""}`}
            onClick={() => setNav("memory")}
          >
            <span className="pa-nav-left">
              <Calendar />
              <span>记忆与日程</span>
            </span>
          </button>

          <button
            className={`pa-nav-item ${nav === "capabilities" ? "active" : ""}`}
            onClick={() => setNav("capabilities")}
          >
            <span className="pa-nav-left">
              <Shield />
              <span>能力与隐私</span>
            </span>
          </button>
        </nav>

        {/* Collapsible & Independently Scrollable Recent Conversations */}
        <div className="pa-recent-section">
          <div className="pa-recent-header">
            <button
              className="pa-recent-toggle"
              onClick={() => setRecentOpen((v) => !v)}
            >
              {recentOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              <span>最近对话</span>
            </button>
            <button
              className="pa-recent-add"
              title="新建对话"
              aria-label="新建对话"
              onClick={createNewSession}
            >
              <Plus size={14} />
            </button>
          </div>

          {recentOpen && (
            <div className="pa-recent-list">
              {sessions.map((s) => {
                const hasPending = s.messages.some(
                  (m) => m.approval?.status === "pending",
                );
                const hasRunning = s.messages.some(
                  (m) => m.approval?.status === "running",
                );
                return (
                  <button
                    key={s.id}
                    className={`pa-chat-item ${nav === "agent" && activeSession.id === s.id ? "active" : ""}`}
                    onClick={() => openSession(s.id)}
                  >
                    <span className="pa-chat-title">{s.title}</span>
                    <span className="pa-chat-meta">
                      {hasRunning ? (
                        <>
                          <span className="pa-chat-dot running" />
                          <span style={{ color: "var(--ok)" }}>运行中</span>
                        </>
                      ) : hasPending ? (
                        <span className="pa-chat-dot" title="有待确认项" />
                      ) : (
                        <span>{s.updatedAt}</span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="pa-sidebar-foot">
          {runningApproval && (
            <div className="pa-bg-status">
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <span style={{ fontWeight: 600 }}>Codex 执行中</span>
                <span style={{ color: "var(--muted)" }}>后台</span>
              </div>
              <div className="pa-progress-track">
                <div className="pa-progress-fill" />
              </div>
            </div>
          )}

          <button
            className={`pa-nav-item ${petVisible ? "active" : ""}`}
            onClick={() => {
              setPetVisible((v) => !v);
              setPetOpen(true);
            }}
          >
            <span className="pa-nav-left">
              <Sparkles />
              <span>桌面伙伴预览</span>
            </span>
          </button>

          <a
            href="/"
            className="pa-nav-item"
            style={{ textDecoration: "none", fontSize: 12.5 }}
          >
            <span className="pa-nav-left">
              <RotateCcw />
              <span>返回旧版 V0.2.3</span>
            </span>
          </a>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="pa-main">
        {/* Top Bar */}
        <header className="pa-header">
          <div className="pa-header-title">
            <h2>
              {nav === "home" && "小屋"}
              {nav === "agent" && activeSession.title}
              {nav === "wiki" && "LLM 知识库"}
              {nav === "memory" && "记忆与日程"}
              {nav === "capabilities" && "能力、感知与隐私"}
            </h2>
            <span className="pa-header-sub">
              {nav === "home" && statusText}
              {nav === "agent" &&
                (primaryMemory
                  ? `当前背景：${primaryMemory.title}（${primaryMemory.dateLabel}）`
                  : "单栏聚焦 · 涉及写入或外发均需原地确认")}
              {nav === "wiki" && "本地知识库与 Obsidian 双向同步 · 事实与建议分离"}
              {nav === "memory" && "记住有截止期的事，忘记不影响原对话与笔记"}
              {nav === "capabilities" && "所有感知默认关闭 · 每次外发前预览"}
            </span>
          </div>

          <div className="pa-header-actions">
            {nav === "agent" && (
              <>
                <button
                  className={`pa-text-btn ${showMemorySide && !drawerDocId && !drawerDraftText ? "active" : ""}`}
                  onClick={() => {
                    setDrawerDocId(null);
                    setDrawerDraftText(null);
                    setShowMemorySide((v) => !v);
                  }}
                >
                  <GitBranch />
                  <span>{showMemorySide && !drawerDocId ? "收起记忆联动" : "记忆联动"}</span>
                </button>
                <button
                  className={`pa-text-btn ${drawerDocId ? "active" : ""}`}
                  onClick={() => {
                    setDrawerDraftText(null);
                    setDrawerDocId(drawerDocId ? null : "doc-coast");
                  }}
                >
                  <FileText />
                  <span>{drawerDocId ? "收起文档" : "查看关联文档"}</span>
                </button>
              </>
            )}
            {nav === "memory" && (
              <div style={{ display: "flex", gap: 4 }}>
                <button
                  className={`pa-text-btn ${memoryViewMode === "graph" ? "active" : ""}`}
                  onClick={() => setMemoryViewMode("graph")}
                >
                  关系图谱
                </button>
                <button
                  className={`pa-text-btn ${memoryViewMode === "list" ? "active" : ""}`}
                  onClick={() => setMemoryViewMode("list")}
                >
                  列表
                </button>
              </div>
            )}
          </div>
        </header>

        {/* View 1: Home (Companion + Agent Briefing + Multimodal Drop) */}
        {nav === "home" && (
          <div className="pa-scroll">
            <div className="pa-container">
              <div className="pa-home-hero">
                <PuddingAvatar state={puddingState} size={118} />
                <h1>下午好，布丁在帮你盯着这些事</h1>
                <div className="pa-state-line">
                  <span>{statusText}</span>
                  <button
                    className="pa-link-inline"
                    onClick={() => setWhyOpen((v) => !v)}
                  >
                    为什么？
                  </button>
                </div>

                {whyOpen && (
                  <div className="pa-why-box">
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: 13,
                        fontWeight: 600,
                      }}
                    >
                      <span>当前姿态：{puddingState}</span>
                      <button
                        className="pa-text-btn"
                        style={{ padding: 2 }}
                        onClick={() => setWhyOpen(false)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                    <p
                      style={{
                        margin: "6px 0 10px",
                        fontSize: 13,
                        color: "var(--muted)",
                        lineHeight: 1.55,
                      }}
                    >
                      姿态由 Agent 状态机驱动，优先级：后台执行（戴耳机） &gt; 正在整理（书写） &gt; 等你确认（举手） &gt; 活跃生活主题（看地图 / 读书） &gt; 待机。
                    </p>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        className="pa-btn-secondary"
                        onClick={() => {
                          setNav("memory");
                          setWhyOpen(false);
                        }}
                      >
                        管理记忆与主题
                      </button>
                      <button
                        className="pa-btn-secondary"
                        onClick={() => {
                          setNav("capabilities");
                          setWhyOpen(false);
                        }}
                      >
                        检查感知授权
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Multimodal Drop Composer */}
              <div className="pa-composer">
                {attachment && (
                  <div className="pa-attach-chip">
                    <Paperclip size={13} />
                    <span>{attachment.name}</span>
                    <button
                      style={{ padding: 2 }}
                      onClick={() => setAttachment(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
                <textarea
                  rows={2}
                  placeholder="交代一件事给布丁，或随手丢一张报错截图 / PDF 进来…"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      submitAgentPrompt();
                    }
                  }}
                />
                <div className="pa-composer-foot">
                  <div className="pa-drop-bar">
                    <button
                      className="pa-text-btn"
                      onClick={() => {
                        setAttachment({ name: "cursor_error_screenshot.png", kind: "image" });
                        setDraft("帮我看看这个分页报错，交给 Codex 出一份最小修复方案");
                      }}
                    >
                      <ImageIcon />
                      <span>丢入报错截图</span>
                    </button>
                    <button
                      className="pa-text-btn"
                      onClick={() =>
                        submitAgentPrompt("安排一个周四晚上的考前错题复盘提醒")
                      }
                    >
                      <Clock />
                      <span>设考前提醒</span>
                    </button>
                    <button
                      className="pa-text-btn"
                      onClick={() => setNav("capabilities")}
                    >
                      <Eye />
                      <span>
                        感知：{obsSources.some((o) => o.enabled) ? "已授权" : "已关闭"}
                      </span>
                    </button>
                  </div>
                  <button
                    className="pa-btn-primary"
                    disabled={!draft.trim() && !attachment}
                    onClick={() => submitAgentPrompt()}
                  >
                    <ArrowUp size={14} />
                    <span>交给布丁</span>
                  </button>
                </div>
              </div>

              {/* Briefing: Waiting for User Decision */}
              <div className="pa-section-label">
                <span>等你拍板与接着推进</span>
                <span>{pendingApprovals.length + clues.length + activeMemories.length} 项</span>
              </div>

              <div className="pa-brief-list">
                {clues.map((c) => (
                  <div key={c.id} className="pa-brief-row">
                    <div className="pa-brief-main">
                      <div className="pa-brief-title">{c.text}</div>
                      <div className="pa-brief-desc">
                        感知线索 · 来自 {c.sourceName}（仅本地识别，未写入任何文件）
                      </div>
                    </div>
                    <div className="pa-brief-actions">
                      <button
                        className="pa-text-btn"
                        onClick={() => setClues((prev) => prev.filter((x) => x.id !== c.id))}
                      >
                        忽略
                      </button>
                      <button
                        className="pa-btn-primary"
                        onClick={() => {
                          setClues((prev) => prev.filter((x) => x.id !== c.id));
                          setNav("agent");
                          notify("已归入周末海边工作流");
                        }}
                      >
                        {c.actionLabel}
                      </button>
                    </div>
                  </div>
                ))}

                {pendingApprovals.map((item) => (
                  <div key={item.msg.id} className="pa-brief-row">
                    <div className="pa-brief-main">
                      <div className="pa-brief-title">{item.msg.approval?.title}</div>
                      <div className="pa-brief-desc">
                        来自对话「{item.sessionTitle}」· {item.msg.approval?.target}
                      </div>
                    </div>
                    <div className="pa-brief-actions">
                      <button
                        className="pa-btn-secondary"
                        onClick={() => openSession(item.sessionId)}
                      >
                        去对话确认
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  </div>
                ))}

                {activeMemories.map((mem) => (
                  <div key={mem.id} className="pa-brief-row">
                    <div className="pa-brief-main">
                      <div className="pa-brief-title">
                        {mem.title} · {mem.dateLabel}（{mem.countdown}）
                      </div>
                      <div className="pa-brief-desc">
                        {mem.statusNote} · 原话记录于 {mem.sourceTime}
                      </div>
                    </div>
                    <div className="pa-brief-actions">
                      <button
                        className="pa-text-btn"
                        onClick={() => {
                          setSelectedWikiId(mem.linkedDocId);
                          setNav("wiki");
                        }}
                      >
                        看笔记
                      </button>
                      <button
                        className="pa-btn-secondary"
                        onClick={() => setNav("agent")}
                      >
                        继续聊
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* View 2: Agent Workspace (Clean Single-Column + Trace + Inline Approvals + On-Demand Drawer) */}
        {nav === "agent" && (
          <div className="pa-content">
            <div className="pa-workspace-col">
              <div className="pa-stream" ref={streamRef}>
                <div className="pa-stream-inner">
                  {messages.length === 0 && (
                    <div
                      style={{
                        textAlign: "center",
                        padding: "56px 16px 24px",
                        color: "var(--muted)",
                        fontSize: 13.5,
                      }}
                    >
                      <PuddingAvatar state={puddingState} size={74} />
                      <div style={{ marginTop: 12, color: "var(--ink)", fontWeight: 600 }}>
                        新对话已开启，全局记忆与本地 Wiki 已就绪
                      </div>
                      <div style={{ marginTop: 6, fontSize: 12.5 }}>
                        试试直接问一句「昨天还有什么没定？」，体验跨会话接续记忆
                      </div>
                    </div>
                  )}
                  {messages.map((m) => (
                    <div
                      key={m.id}
                      className={`pa-turn-selectable ${focusedMsgId === m.id ? "focused" : ""}`}
                      onClick={() => setFocusedMsgId(m.id)}
                    >
                      {m.role === "user" ? (
                        <div className="pa-turn-user">
                          {m.attachment && (
                            <div className="pa-attach-chip" style={{ marginBottom: 2 }}>
                              <Paperclip size={12} />
                              <span>{m.attachment.name}</span>
                            </div>
                          )}
                          <div className="pa-user-bubble">{m.text}</div>
                        </div>
                      ) : (
                        <div className="pa-turn-agent">
                          <PuddingAvatar
                            state={
                              m.approval?.status === "running"
                                ? "working"
                                : m.approval?.status === "pending"
                                  ? "waiting"
                                  : "idle"
                            }
                            size={34}
                            animate={m.approval?.status === "running"}
                          />
                          <div className="pa-agent-body">
                            {/* Collapsible Execution Trace */}
                            {m.steps && m.steps.length > 0 && (
                              <div className="pa-trace">
                                <button
                                  className="pa-trace-toggle"
                                  onClick={() =>
                                    setExpandedTraces((prev) => ({
                                      ...prev,
                                      [m.id]: !prev[m.id],
                                    }))
                                  }
                                >
                                  {expandedTraces[m.id] ? (
                                    <ChevronDown size={13} />
                                  ) : (
                                    <ChevronRight size={13} />
                                  )}
                                  <span>已执行 {m.steps.length} 个步骤</span>
                                </button>
                                {expandedTraces[m.id] && (
                                  <div className="pa-trace-steps">
                                    {m.steps.map((st) => (
                                      <div key={st.id} className="pa-trace-step">
                                        <Check size={12} color="#297450" />
                                        <strong>{st.label}</strong>
                                        {st.detail && <span>· {st.detail}</span>}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            <div className="pa-prose">
                              <Markdown text={m.text} />
                            </div>

                            {/* Subtle Auto-Memory Notice (Non-blocking, clickable to inspect/correct) */}
                            {m.memoryNotice && (
                              <div
                                style={{
                                  marginTop: 8,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  padding: "6px 10px",
                                  borderRadius: 7,
                                  background: "var(--surface-sub)",
                                  border: "1px solid var(--line)",
                                  fontSize: 12,
                                  color: "var(--muted)",
                                }}
                              >
                                <span>✦ {m.memoryNotice.label}</span>
                                <button
                                  className="pa-link-inline"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setSelectedMemoryId(m.memoryNotice!.memoryId);
                                    setSelectedGraphNodeId(m.memoryNotice!.memoryId);
                                    setNav("memory");
                                  }}
                                >
                                  查看 / 纠正
                                </button>
                              </div>
                            )}

                            {/* Subtle Auto Local Wiki Update Notice (Reversible) */}
                            {m.autoWikiUpdate && (
                              <div
                                style={{
                                  marginTop: 6,
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 8,
                                  padding: "6px 10px",
                                  borderRadius: 7,
                                  background: m.autoWikiUpdate.undone
                                    ? "var(--surface-sub)"
                                    : "var(--ok-bg)",
                                  border: "1px solid var(--line)",
                                  fontSize: 12,
                                  color: m.autoWikiUpdate.undone
                                    ? "var(--muted)"
                                    : "var(--ok)",
                                }}
                              >
                                <span>
                                  {m.autoWikiUpdate.undone
                                    ? `已撤销对《${m.autoWikiUpdate.docTitle}》的自动更新`
                                    : `✓ ${m.autoWikiUpdate.summary}`}
                                </span>
                                <div style={{ display: "flex", gap: 6 }}>
                                  <button
                                    className="pa-link-inline"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setDrawerDraftText(null);
                                      setDrawerDocId(m.autoWikiUpdate!.docId);
                                    }}
                                  >
                                    查看文档
                                  </button>
                                  {!m.autoWikiUpdate.undone && (
                                    <button
                                      className="pa-link-inline"
                                      style={{ color: "var(--muted)" }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        const docId = m.autoWikiUpdate!.docId;
                                        setDocs((prev) =>
                                          prev.map((d) =>
                                            d.id === docId
                                              ? { ...d, content: d.previousContent }
                                              : d,
                                          ),
                                        );
                                        setMessages((prev) =>
                                          prev.map((item) =>
                                            item.id === m.id && item.autoWikiUpdate
                                              ? {
                                                  ...item,
                                                  autoWikiUpdate: {
                                                    ...item.autoWikiUpdate,
                                                    undone: true,
                                                  },
                                                }
                                              : item,
                                          ),
                                        );
                                        notify("已撤销本次本地 Wiki 自动更新");
                                      }}
                                    >
                                      撤销
                                    </button>
                                  )}
                                </div>
                              </div>
                            )}

                            {/* Inline Human-in-the-Loop Approval Card */}
                            {m.approval && (
                              <div className="pa-approval">
                                <div className="pa-approval-head">
                                  <div className="pa-approval-title">
                                    {m.approval.kind === "wiki_write" && <FileText size={15} />}
                                    {m.approval.kind === "delegate_codex" && <Cpu size={15} />}
                                    {m.approval.kind === "schedule_reminder" && <Clock size={15} />}
                                    <span>{m.approval.title}</span>
                                  </div>
                                  <span className="pa-approval-target">
                                    {m.approval.target}
                                  </span>
                                </div>

                                <div className="pa-approval-body">
                                  <div style={{ color: "var(--muted)", marginBottom: 6 }}>
                                    {m.approval.summary}
                                  </div>

                                  {m.approval.kind === "wiki_write" &&
                                    m.approval.before &&
                                    m.approval.after && (
                                      <div style={{ marginTop: 8 }}>
                                        <Changes
                                          before={m.approval.before}
                                          after={m.approval.after}
                                        />
                                      </div>
                                    )}

                                  {m.approval.kind === "delegate_codex" &&
                                    m.approval.payloadPreview && (
                                      <pre className="pa-approval-code">
                                        {m.approval.payloadPreview}
                                      </pre>
                                    )}

                                  {m.approval.status === "running" && (
                                    <div style={{ marginTop: 10 }}>
                                      <div style={{ fontSize: 12, color: "var(--accent-strong)" }}>
                                        Codex 正在后台运行，完成后结果会先作为草稿呈现…
                                      </div>
                                      <div className="pa-progress-track">
                                        <div className="pa-progress-fill" />
                                      </div>
                                    </div>
                                  )}

                                  {m.approval.status === "completed" &&
                                    m.approval.resultDraft && (
                                      <div
                                        style={{
                                          marginTop: 10,
                                          padding: "10px 12px",
                                          borderRadius: 8,
                                          background: "var(--ok-bg)",
                                          border: "1px solid rgba(41,116,80,0.2)",
                                        }}
                                      >
                                        <div
                                          style={{
                                            fontSize: 12,
                                            fontWeight: 600,
                                            color: "var(--ok)",
                                            marginBottom: 4,
                                          }}
                                        >
                                          已带回结果草稿（尚未写入你的文档）
                                        </div>
                                        <Markdown text={m.approval.resultDraft} />
                                      </div>
                                    )}
                                </div>

                                <div className="pa-approval-foot">
                                  <span style={{ fontSize: 12, color: "var(--muted)" }}>
                                    {m.approval.scope}
                                  </span>

                                  <div style={{ display: "flex", gap: 8 }}>
                                    {m.approval.status === "pending" && (
                                      <>
                                        <button
                                          className="pa-text-btn"
                                          onClick={() => handleReject(m.id)}
                                        >
                                          取消
                                        </button>
                                        <button
                                          className="pa-btn-primary"
                                          onClick={() => handleApprove(m.id)}
                                        >
                                          <Check size={14} />
                                          <span>
                                            {m.approval.kind === "wiki_write"
                                              ? "批准写入"
                                              : m.approval.kind === "delegate_codex"
                                                ? "批准委派"
                                                : "批准排期"}
                                          </span>
                                        </button>
                                      </>
                                    )}

                                    {m.approval.status === "approved" && (
                                      <>
                                        <span className="pa-status-ok">
                                          <Check size={14} /> 已执行
                                        </span>
                                        {m.approval.wikiDocId && (
                                          <button
                                            className="pa-text-btn"
                                            onClick={() => {
                                              setDrawerDraftText(null);
                                              setDrawerDocId(m.approval!.wikiDocId!);
                                            }}
                                          >
                                            查看文档
                                          </button>
                                        )}
                                      </>
                                    )}

                                    {m.approval.status === "completed" && (
                                      <>
                                        <button
                                          className="pa-btn-secondary"
                                          onClick={() => {
                                            setDrawerDocId(null);
                                            setDrawerDraftText({
                                              title: "Codex 返回草稿",
                                              content: m.approval!.resultDraft || "",
                                              targetDocId: m.approval!.wikiDocId,
                                            });
                                          }}
                                        >
                                          在侧栏审阅
                                        </button>
                                        <button
                                          className="pa-btn-primary"
                                          onClick={() => {
                                            if (m.approval?.wikiDocId && m.approval.resultDraft) {
                                              setWritingPulse(true);
                                              setDocs((prev) =>
                                                prev.map((d) =>
                                                  d.id === m.approval!.wikiDocId
                                                    ? {
                                                        ...d,
                                                        previousContent: d.content,
                                                        content: `${d.content.trimEnd()}\n\n${m.approval!.resultDraft}\n`,
                                                        updatedAt: "刚刚",
                                                      }
                                                    : d,
                                                ),
                                              );
                                              setMessages((prev) =>
                                                prev.map((item) =>
                                                  item.id === m.id && item.approval
                                                    ? {
                                                        ...item,
                                                        approval: {
                                                          ...item.approval,
                                                          status: "approved",
                                                        },
                                                      }
                                                    : item,
                                                ),
                                              );
                                              notify("已将 Codex 草稿写入项目笔记");
                                              window.setTimeout(() => setWritingPulse(false), 1600);
                                            }
                                          }}
                                        >
                                          接受并写入笔记
                                        </button>
                                      </>
                                    )}

                                    {m.approval.status === "rejected" && (
                                      <span className="pa-status-muted">已取消 · 无改动</span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Clean Agent Input Dock */}
              <div className="pa-composer-dock">
                <div className="pa-composer-dock-inner">
                  <div className="pa-composer">
                    {attachment && (
                      <div className="pa-attach-chip">
                        <Paperclip size={13} />
                        <span>{attachment.name}</span>
                        <button style={{ padding: 2 }} onClick={() => setAttachment(null)}>
                          <X size={12} />
                        </button>
                      </div>
                    )}
                    <textarea
                      rows={2}
                      placeholder="继续交代任务，例如「帮我把报错交给 Codex 查」「设个考前提醒」…"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          submitAgentPrompt();
                        }
                      }}
                    />
                    <div className="pa-composer-foot">
                      <div className="pa-drop-bar">
                        <button
                          className="pa-text-btn"
                          onClick={() =>
                            setAttachment({ name: "cursor_error_screenshot.png", kind: "image" })
                          }
                        >
                          <ImageIcon />
                          <span>附截图</span>
                        </button>
                        <button
                          className="pa-text-btn"
                          onClick={() =>
                            setAttachment({ name: "spec_v2.pdf", kind: "pdf" })
                          }
                        >
                          <FileCode2 />
                          <span>附文件</span>
                        </button>
                      </div>
                      <button
                        className="pa-btn-primary"
                        disabled={!draft.trim() && !attachment}
                        onClick={() => submitAgentPrompt()}
                      >
                        <ArrowUp size={14} />
                        <span>发送</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Right Panel: Either Document/Draft Drawer OR Live Memory Relation Panel (Single slot) */}
            {(drawerDoc || drawerDraftText || showMemorySide) && (
              <aside className="pa-drawer" style={{ width: drawerDoc || drawerDraftText ? 420 : 350 }}>
                {drawerDoc || drawerDraftText ? (
                  <>
                    <div className="pa-drawer-head">
                      <strong style={{ fontSize: 13.5 }}>
                        {drawerDoc ? drawerDoc.title : drawerDraftText?.title}
                      </strong>
                      <button
                        className="pa-text-btn"
                        style={{ padding: 4 }}
                        onClick={() => {
                          setDrawerDocId(null);
                          setDrawerDraftText(null);
                        }}
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="pa-drawer-body">
                      {drawerDoc && (
                        <>
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--muted)",
                              marginBottom: 14,
                            }}
                          >
                            {drawerDoc.vault} · {drawerDoc.path} · 更新于 {drawerDoc.updatedAt}
                          </div>
                          <div className="pa-prose">
                            <Markdown text={drawerDoc.content} />
                          </div>
                          <div style={{ marginTop: 18 }}>
                            <button
                              className="pa-btn-secondary"
                              onClick={() => {
                                setSelectedWikiId(drawerDoc.id);
                                setDrawerDocId(null);
                                setNav("wiki");
                              }}
                            >
                              在知识库中精修
                            </button>
                          </div>
                        </>
                      )}
                      {drawerDraftText && (
                        <div className="pa-prose">
                          <Markdown text={drawerDraftText.content} />
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div className="pa-drawer-head">
                      <strong style={{ fontSize: 13.5 }}>
                        本轮记忆联动
                      </strong>
                      <button
                        className="pa-text-btn"
                        style={{ padding: 4 }}
                        onClick={() => setShowMemorySide(false)}
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="pa-drawer-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
                      <div>
                        <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 8 }}>
                          点击左侧不同对话，观察高亮焦点平滑切换（节点位置固定）
                        </div>
                        <MemoryGraph
                          nodes={compactNodes}
                          edges={compactEdges}
                          activeIds={workspaceFocus.activeIds}
                          compact
                          onSelect={(node) => {
                            if (node.linkedDocId) {
                              setDrawerDocId(node.linkedDocId);
                            }
                          }}
                        />
                        <div style={{ fontSize: 11.5, color: "var(--faint)", marginTop: 6 }}>
                          当前聚焦：{workspaceFocus.topicLabel} · 高亮表示话题相关，点击节点可查看文档
                        </div>
                      </div>

                      <div>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)", marginBottom: 8 }}>
                          本轮实际引用（单列核对）
                        </div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                          {workspaceFocus.citations.map((c, idx) => (
                            <div key={idx} className="pa-cite-box">
                              <div style={{ fontWeight: 600, marginBottom: 2 }}>{c.title}</div>
                              <div style={{ color: "var(--muted)" }}>“{c.excerpt}”</div>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </aside>
            )}
          </div>
        )}

        {/* View 3: LLM Wiki (Two-layer: Pudding Local Wiki + Read-only Sources) */}
        {nav === "wiki" && (
          <div className="pa-two-col">
            <div className="pa-list-col">
              <div
                style={{
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--muted)",
                  padding: "4px 10px 6px",
                }}
              >
                布丁本地 Wiki（自动维护）
              </div>
              {docs.map((d) => (
                <button
                  key={d.id}
                  className={`pa-list-row ${!selectedSourceId && selectedDoc.id === d.id ? "active" : ""}`}
                  onClick={() => {
                    setSelectedSourceId(null);
                    setSelectedWikiId(d.id);
                    setWikiEditMode(false);
                  }}
                >
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>{d.title}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    布丁本地库 · {d.updatedAt}
                  </div>
                  {(d.suggestions.length > 0 || (d.conflict && !d.conflict.resolved)) && (
                    <div style={{ fontSize: 11.5, color: "var(--accent-strong)" }}>
                      {d.conflict && !d.conflict.resolved
                        ? "存在外部修改冲突"
                        : `${d.suggestions.length} 条待采纳建议`}
                    </div>
                  )}
                </button>
              ))}

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  fontSize: 11.5,
                  fontWeight: 600,
                  color: "var(--muted)",
                  padding: "16px 10px 6px",
                  borderTop: "1px solid var(--line)",
                  marginTop: 10,
                }}
              >
                <span>只读原始资料（永不改写）</span>
                <button
                  className="pa-link-inline"
                  style={{ fontSize: 11.5 }}
                  onClick={() => {
                    const newSrc: SourceItem = {
                      id: `src-${Date.now()}`,
                      title: "用户上传_需求评审纪要.pdf",
                      kind: "pdf",
                      origin: "刚刚上传 · 只读存档",
                      addedAt: "刚刚",
                      excerpt:
                        "核心结论：首版聚焦桌面伙伴低打扰捕获 + 本地 Wiki 自动维护，原始导入文件保持绝对只读。",
                      linkedWikiId: "doc-api",
                    };
                    setSources((prev) => [newSrc, ...prev]);
                    setSelectedSourceId(newSrc.id);
                    notify("已导入只读参考资料（原文件不会被修改）");
                  }}
                >
                  + 上传
                </button>
              </div>
              {sources.map((s) => (
                <button
                  key={s.id}
                  className={`pa-list-row ${selectedSourceId === s.id ? "active" : ""}`}
                  onClick={() => setSelectedSourceId(s.id)}
                >
                  <div style={{ fontSize: 13, fontWeight: 550 }}>{s.title}</div>
                  <div style={{ fontSize: 11.5, color: "var(--muted)" }}>
                    只读 · {s.addedAt}
                  </div>
                </button>
              ))}
            </div>

            <div className="pa-detail-col">
              {selectedSourceId ? (
                (() => {
                  const src = sources.find((s) => s.id === selectedSourceId) ?? sources[0];
                  return (
                    <div style={{ maxWidth: 680 }}>
                      <div
                        style={{
                          padding: "8px 12px",
                          borderRadius: 8,
                          background: "var(--surface-sub)",
                          border: "1px solid var(--line)",
                          fontSize: 12.5,
                          color: "var(--muted)",
                          marginBottom: 16,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                        }}
                      >
                        <span>🔒 绝对只读原始文件 · Pudding 仅建本地索引，永不改写原文件</span>
                        <span>{src.addedAt}</span>
                      </div>
                      <h2 style={{ margin: "0 0 6px", fontSize: 20 }}>{src.title}</h2>
                      <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 18 }}>
                        来源：{src.origin}
                      </div>
                      <div
                        style={{
                          padding: "14px 16px",
                          borderRadius: 10,
                          background: "var(--surface-sub)",
                          border: "1px solid var(--line)",
                          fontSize: 14,
                          lineHeight: 1.7,
                          marginBottom: 18,
                        }}
                      >
                        {src.excerpt}
                      </div>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          className="pa-btn-primary"
                          onClick={() => {
                            const targetId = src.linkedWikiId || "doc-coast";
                            setWritingPulse(true);
                            setDocs((prev) =>
                              prev.map((d) =>
                                d.id === targetId
                                  ? {
                                      ...d,
                                      previousContent: d.content,
                                      content: `${d.content.trimEnd()}\n\n## 来自《${src.title}》的提炼\n- ${src.excerpt}\n`,
                                      updatedAt: "刚刚提炼",
                                    }
                                  : d,
                              ),
                            );
                            setSelectedSourceId(null);
                            setSelectedWikiId(targetId);
                            notify(`已提炼进布丁本地 Wiki（原文件《${src.title}》保持只读）`);
                            window.setTimeout(() => setWritingPulse(false), 1500);
                          }}
                        >
                          <Sparkles size={14} />
                          <span>让布丁提炼进本地 Wiki</span>
                        </button>
                      </div>
                    </div>
                  );
                })()
              ) : (
                <div style={{ maxWidth: 680 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      marginBottom: 16,
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 12, color: "var(--muted)" }}>
                        布丁本地 Wiki · {selectedDoc.path}
                      </div>
                    </div>
                    <button
                      className="pa-btn-secondary"
                      onClick={() => setWikiEditMode((v) => !v)}
                    >
                      {wikiEditMode ? "完成编辑" : "编辑原文"}
                    </button>
                  </div>

                {/* External Conflict Banner */}
                {selectedDoc.conflict && !selectedDoc.conflict.resolved && (
                  <div
                    className="pa-approval"
                    style={{ marginBottom: 16, borderColor: "rgba(181,61,44,0.35)" }}
                  >
                    <div className="pa-approval-head">
                      <span className="pa-approval-title" style={{ color: "var(--danger)" }}>
                        检测到外部并发修改（未覆盖原文件）
                      </span>
                      <button
                        className="pa-btn-secondary"
                        onClick={() => {
                          setDocs((prev) =>
                            prev.map((d) =>
                              d.id === selectedDoc.id && d.conflict
                                ? { ...d, conflict: { ...d.conflict, resolved: true } }
                                : d,
                            ),
                          );
                          notify("已保留双方内容并标记冲突已处理");
                        }}
                      >
                        保留双方并消除提示
                      </button>
                    </div>
                    <div className="pa-approval-body">
                      {selectedDoc.conflict.externalNote}
                    </div>
                  </div>
                )}

                {/* Pending Model Suggestions (Separate from Confirmed Facts) */}
                {selectedDoc.suggestions.map((sug) => (
                  <div
                    key={sug.id}
                    className="pa-approval"
                    style={{ marginBottom: 16, borderStyle: "dashed" }}
                  >
                    <div className="pa-approval-head">
                      <span className="pa-approval-title">
                        <Sparkles size={14} color="#c8741e" />
                        模型建议（尚未写入确定正文）
                      </span>
                      <span className="pa-approval-target">{sug.source}</span>
                    </div>
                    <div className="pa-approval-body">{sug.text}</div>
                    <div className="pa-approval-foot">
                      <span style={{ fontSize: 12, color: "var(--muted)" }}>
                        事实与建议分离，采纳后才合并
                      </span>
                      <div style={{ display: "flex", gap: 8 }}>
                        <button
                          className="pa-text-btn"
                          onClick={() =>
                            setDocs((prev) =>
                              prev.map((d) =>
                                d.id === selectedDoc.id
                                  ? {
                                      ...d,
                                      suggestions: d.suggestions.filter(
                                        (s) => s.id !== sug.id,
                                      ),
                                    }
                                  : d,
                              ),
                            )
                          }
                        >
                          忽略
                        </button>
                        <button
                          className="pa-btn-primary"
                          onClick={() => adoptWikiSuggestion(selectedDoc.id, sug.id)}
                        >
                          采纳写入
                        </button>
                      </div>
                    </div>
                  </div>
                ))}

                {wikiEditMode ? (
                  <textarea
                    value={selectedDoc.content}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDocs((prev) =>
                        prev.map((d) =>
                          d.id === selectedDoc.id
                            ? { ...d, content: val, updatedAt: "刚刚编辑" }
                            : d,
                        ),
                      );
                    }}
                    style={{
                      width: "100%",
                      minHeight: 380,
                      padding: 14,
                      borderRadius: 8,
                      border: "1px solid var(--line-strong)",
                      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                      fontSize: 13,
                      lineHeight: 1.65,
                    }}
                  />
                ) : (
                  <div className="pa-prose">
                    <Markdown text={selectedDoc.content} />
                  </div>
                )}

                {selectedDoc.backlinks.length > 0 && (
                  <div
                    style={{
                      marginTop: 24,
                      paddingTop: 14,
                      borderTop: "1px solid var(--line)",
                      fontSize: 12.5,
                      color: "var(--muted)",
                    }}
                  >
                    双链关联：{selectedDoc.backlinks.map((b) => `[[${b}]]`).join(" · ")}
                  </div>
                )}
              </div>
              )}
            </div>
          </div>
        )}

        {/* View 4: Memory & Schedule (Interactive Association Graph + Detail) */}
        {nav === "memory" && (
          <div className="pa-two-col">
            {memoryViewMode === "graph" ? (
              <div
                style={{
                  flex: 1,
                  minWidth: 0,
                  padding: "20px 24px",
                  overflowY: "auto",
                  background: "var(--bg)",
                }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    justifyContent: "space-between",
                    marginBottom: 12,
                  }}
                >
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                    记忆关联网络（点击任意节点高亮关联路径）
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    虚线表示建议项或跨事件衔接 · 忘记事件会断开连线但保留独立笔记
                  </div>
                </div>
                <MemoryGraph
                  nodes={fullGraphNodes}
                  edges={fullGraphEdges}
                  selectedId={selectedGraphNode.id}
                  onSelect={(node) => {
                    setSelectedGraphNodeId(node.id);
                    if (node.linkedMemoryId) setSelectedMemoryId(node.linkedMemoryId);
                  }}
                />
              </div>
            ) : (
              <div className="pa-list-col">
                <div
                  style={{
                    fontSize: 11.5,
                    fontWeight: 600,
                    color: "var(--muted)",
                    padding: "4px 10px 8px",
                  }}
                >
                  布丁记住的事件
                </div>
                {memories.map((m) => (
                  <button
                    key={m.id}
                    className={`pa-list-row ${selectedMemory.id === m.id ? "active" : ""}`}
                    onClick={() => {
                      setSelectedMemoryId(m.id);
                      setSelectedGraphNodeId(m.id);
                    }}
                  >
                    <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                      {m.title} {m.pinned ? "· 已固定" : ""}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--muted)" }}>
                      {m.forgotten ? "已忘记（对话与笔记已保留）" : `${m.dateLabel} · ${m.countdown}`}
                    </div>
                  </button>
                ))}
              </div>
            )}

            <div
              className="pa-detail-col"
              style={{
                flex: memoryViewMode === "graph" ? "none" : 1,
                width: memoryViewMode === "graph" ? 360 : undefined,
                borderLeft: memoryViewMode === "graph" ? "1px solid var(--line)" : undefined,
              }}
            >
              <div style={{ maxWidth: 640 }}>
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}>
                  {selectedGraphNode.kind === "event"
                    ? "记忆事件"
                    : selectedGraphNode.kind === "note"
                      ? "知识库文档"
                      : selectedGraphNode.kind === "task"
                        ? "外部委派任务"
                        : selectedGraphNode.kind === "concept"
                          ? "核心概念"
                          : "关联节点"}
                </div>
                <h3 style={{ margin: "0 0 6px", fontSize: 18 }}>
                  {memoryViewMode === "graph" ? selectedGraphNode.label : selectedMemory.title}
                </h3>

                {selectedGraphNode.linkedMemoryId && (
                  <div style={{ fontSize: 13, color: "var(--muted)", marginBottom: 14 }}>
                    {selectedMemory.forgotten
                      ? "该事件已忘记，主题提示与关联边已断开；原对话和笔记仍完整保留。"
                      : `${selectedMemory.dateLabel} · ${selectedMemory.countdown} · ${selectedMemory.statusNote}`}
                  </div>
                )}

                {(selectedGraphNode.sourceQuote || memoryViewMode === "list") && (
                  <div
                    style={{
                      padding: "10px 12px",
                      borderLeft: "2.5px solid var(--accent)",
                      background: "var(--surface-sub)",
                      borderRadius: "0 8px 8px 0",
                      marginBottom: 16,
                      fontSize: 13,
                    }}
                  >
                    <div style={{ fontSize: 11.5, color: "var(--muted)", marginBottom: 4 }}>
                      来源原话
                    </div>
                    “{selectedGraphNode.sourceQuote || selectedMemory.sourceQuote}”
                  </div>
                )}

                {memoryViewMode === "graph" && (
                  <div style={{ marginBottom: 18 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, color: "var(--muted)" }}>
                      直接关联（{connectedNeighbors.length}）
                    </div>
                    <div className="pa-link-list">
                      {connectedNeighbors.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: "var(--faint)", padding: "6px 0" }}>
                          暂无活跃连线（事件已忘记或未建立关联）
                        </div>
                      ) : (
                        connectedNeighbors.map(({ edge, node }) => (
                          <button
                            key={edge.id}
                            className="pa-link-row"
                            onClick={() => {
                              setSelectedGraphNodeId(node.id);
                              if (node.linkedMemoryId) setSelectedMemoryId(node.linkedMemoryId);
                            }}
                          >
                            <span>
                              <strong>{node.label}</strong>
                              <span style={{ color: "var(--muted)", marginLeft: 6 }}>
                                · {edge.relation}
                              </span>
                            </span>
                            <ChevronRight size={14} color="#9a9085" />
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )}

                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {selectedGraphNode.linkedDocId && (
                    <button
                      className="pa-btn-primary"
                      onClick={() => {
                        setSelectedWikiId(selectedGraphNode.linkedDocId!);
                        setNav("wiki");
                      }}
                    >
                      <FileText size={14} />
                      <span>打开关联文档</span>
                    </button>
                  )}

                  {(selectedGraphNode.linkedMemoryId || memoryViewMode === "list") && (
                    <>
                      <button
                        className="pa-btn-secondary"
                        onClick={() => {
                          setMemories((prev) =>
                            prev.map((m) => ({
                              ...m,
                              pinned: m.id === selectedMemory.id ? !m.pinned : false,
                              forgotten: m.id === selectedMemory.id ? false : m.forgotten,
                            })),
                          );
                          notify("已切换布丁优先展示主题");
                        }}
                      >
                        <Pin size={14} />
                        <span>{selectedMemory.pinned ? "取消固定" : "设为当前主题"}</span>
                      </button>

                      <button
                        className="pa-btn-secondary"
                        onClick={() => {
                          setMemories((prev) =>
                            prev.map((m) =>
                              m.id === selectedMemory.id
                                ? {
                                    ...m,
                                    dateLabel: "12 月 26–27 日",
                                    countdown: "9 天后",
                                    forgotten: false,
                                  }
                                : m,
                            ),
                          );
                          notify("日期已顺延一周，图谱与小屋已同步");
                        }}
                      >
                        <Calendar size={14} />
                        <span>顺延一周</span>
                      </button>

                      <button
                        className="pa-btn-secondary"
                        style={{ color: selectedMemory.forgotten ? "var(--ink)" : "var(--danger)" }}
                        onClick={() => {
                          setMemories((prev) =>
                            prev.map((m) =>
                              m.id === selectedMemory.id
                                ? { ...m, forgotten: !m.forgotten, pinned: false }
                                : m,
                            ),
                          );
                          notify(
                            selectedMemory.forgotten
                              ? "已恢复事件记忆与连线"
                              : "已忘记此事件（关联边已断开，独立笔记保留）",
                          );
                        }}
                      >
                        <Trash2 size={14} />
                        <span>{selectedMemory.forgotten ? "恢复记忆" : "忘记此事件"}</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* View 5: Capabilities, Observation & Privacy */}
        {nav === "capabilities" && (
          <div className="pa-scroll">
            <div className="pa-container">
              <div className="pa-setting-group">
                <h3>桌面环境感知（默认全部关闭）</h3>
                <p>
                  由你逐项授权。开启后只在本地提炼待确认线索；随时撤销授权，未处理队列立刻清空。
                </p>
                {obsSources.map((obs) => (
                  <div key={obs.id} className="pa-setting-row">
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 550 }}>{obs.name}</div>
                      <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{obs.desc}</div>
                    </div>
                    <button
                      className={`pa-switch ${obs.enabled ? "on" : ""}`}
                      role="switch"
                      aria-checked={obs.enabled}
                      onClick={() => toggleObservation(obs.id)}
                    >
                      <span className="pa-switch-thumb" />
                    </button>
                  </div>
                ))}
                <div style={{ marginTop: 12 }}>
                  <button className="pa-btn-secondary" onClick={simulateClue}>
                    模拟捕获一条桌面感知线索（需先开启上方任一开关）
                  </button>
                </div>
              </div>

              <div className="pa-setting-group">
                <h3>工具与外部 Agent 连接</h3>
                <p>读权限、写目录权限与外部委派分开控制，所有外发前均可预览正文。</p>
                {tools.map((t) => (
                  <div key={t.id} className="pa-setting-row">
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 550 }}>
                        {t.name} · <span style={{ fontWeight: 400, color: "var(--muted)" }}>{t.role}</span>
                      </div>
                      <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{t.permission}</div>
                    </div>
                    <button
                      className={`pa-switch ${t.connected ? "on" : ""}`}
                      role="switch"
                      aria-checked={t.connected}
                      onClick={() =>
                        setTools((prev) =>
                          prev.map((x) =>
                            x.id === t.id ? { ...x, connected: !x.connected } : x,
                          ),
                        )
                      }
                    >
                      <span className="pa-switch-thumb" />
                    </button>
                  </div>
                ))}
              </div>

              <div className="pa-setting-group">
                <h3>后台任务与定时跟进</h3>
                <p>后台执行与到期提醒只在状态栏与桌面伙伴轻提示，不打断当前输入焦点。</p>
                {jobs.map((j) => (
                  <div key={j.id} className="pa-setting-row">
                    <div>
                      <div style={{ fontSize: 13.5, fontWeight: 550 }}>{j.title}</div>
                      <div style={{ fontSize: 12.5, color: "var(--muted)" }}>{j.cadence}</div>
                    </div>
                    <span
                      style={{
                        fontSize: 12.5,
                        color:
                          j.status === "running"
                            ? "var(--accent-strong)"
                            : j.status === "done"
                              ? "var(--ok)"
                              : "var(--muted)",
                        fontWeight: 500,
                      }}
                    >
                      {j.lastRun}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Floating Desktop Companion Preview */}
      {petVisible && (
        <div className="pa-pet-float">
          {petOpen && (
            <div className="pa-pet-card">
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                }}
              >
                <strong style={{ fontSize: 13 }}>桌面伙伴 · {statusText}</strong>
                <button
                  className="pa-text-btn"
                  style={{ padding: 2 }}
                  onClick={() => setPetOpen(false)}
                >
                  <X size={14} />
                </button>
              </div>
              <div style={{ display: "flex", gap: 6, marginBottom: 8 }}>
                <input
                  value={petInput}
                  onChange={(e) => setPetInput(e.target.value)}
                  placeholder="快速交代一句话，Esc 收起…"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && petInput.trim()) {
                      submitAgentPrompt(petInput);
                      setPetInput("");
                    }
                  }}
                  style={{
                    flex: 1,
                    padding: "6px 9px",
                    borderRadius: 7,
                    border: "1px solid var(--line-strong)",
                    fontSize: 12.5,
                    outline: "none",
                  }}
                />
                <button
                  className="pa-btn-primary"
                  style={{ padding: "6px 10px" }}
                  onClick={() => {
                    if (!petInput.trim()) return;
                    submitAgentPrompt(petInput);
                    setPetInput("");
                  }}
                >
                  <ArrowUp size={13} />
                </button>
              </div>
              <button
                className="pa-text-btn"
                style={{ width: "100%", justifyContent: "center", fontSize: 12 }}
                onClick={() =>
                  submitAgentPrompt("帮我排查这个报错", {
                    name: "desktop_drop_error.png",
                    kind: "image",
                  })
                }
              >
                <Layers size={13} />
                <span>模拟拖一张截图到布丁身上</span>
              </button>
            </div>
          )}

          <button className="pa-pet-dock" onClick={() => setPetOpen((v) => !v)}>
            <PuddingAvatar state={puddingState} size={46} />
            <div style={{ textAlign: "left" }}>
              <div style={{ fontSize: 12.5, fontWeight: 600 }}>Pudding</div>
              <div style={{ fontSize: 11, color: "var(--muted)" }}>{puddingState}</div>
            </div>
          </button>
        </div>
      )}

      {toast && <div className="pa-toast">{toast}</div>}
    </div>
  );
}
