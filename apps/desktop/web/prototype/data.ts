export type Lang = "zh-CN" | "en";

export interface ToolStep {
  id: string;
  label: string;
  detail?: string;
  status: "done" | "running";
}

export interface ApprovalAction {
  id: string;
  kind: "wiki_write" | "delegate_codex" | "schedule_reminder";
  title: string;
  target: string;
  scope: string;
  summary: string;
  status: "pending" | "running" | "approved" | "rejected" | "completed";
  // For wiki_write
  wikiDocId?: string;
  before?: string;
  after?: string;
  // For delegate_codex
  payloadPreview?: string;
  resultDraft?: string;
  // For schedule_reminder
  reminderTime?: string;
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  time: string;
  dayLabel?: string;
  text: string;
  attachment?: { name: string; kind: "image" | "pdf" | "code" };
  steps?: ToolStep[];
  approval?: ApprovalAction;
  memoryNotice?: { label: string; memoryId: string };
  autoWikiUpdate?: {
    docId: string;
    docTitle: string;
    summary: string;
    undone?: boolean;
  };
  sourceQuote?: string;
}

export interface SourceItem {
  id: string;
  title: string;
  kind: "pdf" | "obsidian_readonly" | "agent_session" | "image";
  origin: string;
  addedAt: string;
  excerpt: string;
  linkedWikiId?: string;
}

export interface WikiDoc {
  id: string;
  title: string;
  vault: "Obsidian" | "Local";
  path: string;
  updatedAt: string;
  content: string;
  previousContent: string;
  suggestions: { id: string; text: string; source: string }[];
  backlinks: string[];
  conflict?: { externalNote: string; resolved: boolean };
}

export interface MemoryEvent {
  id: string;
  kind: "trip" | "study";
  title: string;
  dateLabel: string;
  startDate: string;
  endDate: string;
  countdown: string;
  statusNote: string;
  sourceQuote: string;
  sourceTime: string;
  linkedDocId: string;
  pinned?: boolean;
  forgotten?: boolean;
}

export interface ObservationSource {
  id: string;
  name: string;
  desc: string;
  enabled: boolean;
}

export interface ObservationClue {
  id: string;
  sourceName: string;
  text: string;
  actionLabel: string;
  targetMemoryId?: string;
}

export interface ToolConnection {
  id: string;
  name: string;
  role: string;
  permission: string;
  connected: boolean;
}

export interface ScheduledJob {
  id: string;
  title: string;
  cadence: string;
  status: "active" | "running" | "done";
  lastRun: string;
}

export const INITIAL_WIKI: WikiDoc[] = [
  {
    id: "doc-coast",
    title: "周末海边路线",
    vault: "Obsidian",
    path: "Pudding/周末海边路线.md",
    updatedAt: "今天 09:15",
    content: `# 周末海边路线

## 已确认行程
- **日期**：2026-12-19 至 2026-12-20（周六、周日）
- **节奏**：东海岸线散心，不赶景点

## 待定事项
- [ ] 往返高铁班次
- [ ] 周六下午沿海岸步行路线
`,
    previousContent: `# 周末海边路线

## 已确认行程
- **日期**：2026-12-19 至 2026-12-20（周六、周日）
`,
    suggestions: [
      {
        id: "ws-1",
        text: "午班车 11:20 出发更轻松，适合下午直接入住看日落。",
        source: "来自今天 09:17 对话",
      },
    ],
    backlinks: ["冬季短途清单", "东海岸日落点"],
  },
  {
    id: "doc-prob",
    title: "概率论错题本",
    vault: "Local",
    path: "notes/概率论错题本.md",
    updatedAt: "今天 14:22",
    content: `# 概率论错题本

## 条件概率 · 骰子题
掷一次骰子，已知点数是偶数，点数大于 3 的概率是多少？

> **易错点**：忽略了已知条件，把 6 个点数全算了进去。

### 解题思路
1. 缩小样本空间：偶数只有 \`2, 4, 6\`（共 3 种）。
2. 大于 3 的结果有 \`4, 6\`（共 2 种）。
3. 条件概率为 **2/3**。
`,
    previousContent: `# 概率论错题本

## 条件概率 · 骰子题
`,
    suggestions: [
      {
        id: "ws-2",
        text: "补充对比：条件概率 P(A|B) 分母是 P(B)，联合概率 P(AB) 分母是全样本空间。",
        source: "来自今天 14:20 复习对话",
      },
    ],
    backlinks: ["条件概率与独立性", "周五考试安排"],
    conflict: {
      externalNote: "检测到你在 Obsidian 外部修改了第 2 段公式排版，已保留双方版本。",
      resolved: false,
    },
  },
  {
    id: "doc-api",
    title: "任务列表接口重构笔记",
    vault: "Obsidian",
    path: "Pudding/任务列表接口重构.md",
    updatedAt: "昨天 18:40",
    content: `# 任务列表接口重构

## 现状问题
- 列表查询缺少分页游标，数据量上来后首屏慢。
- 状态筛选与排序逻辑耦合在单个 SQL 里。
`,
    previousContent: `# 任务列表接口重构\n`,
    suggestions: [],
    backlinks: ["后端性能排查"],
  },
];

export const INITIAL_MEMORIES: MemoryEvent[] = [
  {
    id: "mem-coast",
    kind: "trip",
    title: "周末海边出游",
    dateLabel: "12 月 19–20 日",
    startDate: "2026-12-19",
    endDate: "2026-12-20",
    countdown: "2 天后",
    statusNote: "往返交通与路线待定",
    sourceQuote: "周末想去海边放松一下，日期定在周六周日，但路线还没想好。",
    sourceTime: "昨天 21:10",
    linkedDocId: "doc-coast",
    pinned: false,
  },
  {
    id: "mem-prob",
    kind: "study",
    title: "概率论考试",
    dateLabel: "12 月 18 日（周五）",
    startDate: "2026-12-18",
    endDate: "2026-12-18",
    countdown: "3 天后",
    statusNote: "条件概率错题待复盘",
    sourceQuote: "周五就考概率论了，这几天帮我盯着条件概率的错题。",
    sourceTime: "昨天 20:05",
    linkedDocId: "doc-prob",
    pinned: false,
  },
];

export const INITIAL_SOURCES: SourceItem[] = [
  {
    id: "src-coast-pdf",
    title: "东海岸冬日攻略.pdf",
    kind: "pdf",
    origin: "手动拖入上传 · 只读存档",
    addedAt: "昨天 21:14",
    excerpt:
      "东湾灯塔冬季日落约在 16:55；早班高铁 07:30 抵达后可沿海岸栈道步行 40 分钟，午班 11:20 适合直接入住看海。",
    linkedWikiId: "doc-coast",
  },
  {
    id: "src-obs-raw",
    title: "Obsidian/概率论课堂原稿.md",
    kind: "obsidian_readonly",
    origin: "外部 Obsidian 原始文件 · 绝对只读",
    addedAt: "3 天前挂载",
    excerpt:
      "P(A|B) = P(AB) / P(B)，注意条件概率本质上是把样本空间压缩到事件 B 内部重新归一化。",
    linkedWikiId: "doc-prob",
  },
  {
    id: "src-codex-log",
    title: "Codex 上周会话摘录 · SQL 排查",
    kind: "agent_session",
    origin: "导入的外部 Agent 会话 · 保留出处",
    addedAt: "昨天 18:35",
    excerpt:
      "建议避免 offset 深分页，改用 (status, updated_at, id) 复合游标索引，保持返回字段向下兼容。",
    linkedWikiId: "doc-api",
  },
];

export interface ChatSession {
  id: string;
  title: string;
  updatedAt: string;
  linkedDocId?: string;
  messages: AgentMessage[];
}

export const INITIAL_SESSIONS: ChatSession[] = [
  {
    id: "sess-coast",
    title: "周末海边路线",
    updatedAt: "09:15",
    linkedDocId: "doc-coast",
    messages: [
      {
        id: "msg-1",
        role: "user",
        time: "09:15",
        dayLabel: "今天",
        text: "昨天关于周末海边，还有什么没定？顺便按高铁帮我比一下早班和午班，整理进路线笔记。",
      },
      {
        id: "msg-2",
        role: "assistant",
        time: "09:15",
        steps: [
          { id: "s1", label: "读取本地记忆", detail: "周末海边出游（12/19–20）", status: "done" },
          { id: "s2", label: "检索只读参考资料", detail: "东海岸冬日攻略.pdf（只读）", status: "done" },
          { id: "s3", label: "自动更新布丁本地 Wiki", detail: "周末海边路线 · 追加高铁候选", status: "done" },
        ],
        text: "出发日期已确认是 **12 月 19–20 日**，目前还差**往返交通**和**周六下午步行路线**。\n\n结合你昨天上传的《东海岸冬日攻略.pdf》，高铁两个候选如下：\n- **早班 07:30**：上午 10 点前到，能多逛一处灯塔，节奏更充实。\n- **午班 11:20**：早上不赶，下午直接入住看 16:55 日落。",
        memoryNotice: {
          label: "已自动记入记忆：周末海边倾向高铁出行（路线仍待定）",
          memoryId: "mem-coast",
        },
        autoWikiUpdate: {
          docId: "doc-coast",
          docTitle: "周末海边路线",
          summary: "已自动追加「高铁候选方案」至布丁本地 Wiki（原 PDF 未改动）",
        },
      },
    ],
  },
  {
    id: "sess-api",
    title: "任务列表接口重构",
    updatedAt: "14:08",
    linkedDocId: "doc-api",
    messages: [
      {
        id: "msg-3",
        role: "user",
        time: "14:08",
        dayLabel: "今天",
        text: "帮我把刚才讨论的任务列表接口重构，交给 Codex 出一份分步改造清单。",
      },
      {
        id: "msg-4",
        role: "assistant",
        time: "14:08",
        steps: [
          { id: "s5", label: "检索项目 Wiki 与只读会话", detail: "任务列表接口重构 · Codex 上周摘录", status: "done" },
          { id: "s6", label: "组装委派上下文", detail: "已剔除无关聊天，仅附接口现状", status: "done" },
        ],
        text: "我已准备好发给 **Codex** 的任务说明。外发前请核对目标工具和正文，批准后我会在后台跟进，跑完把结果草稿交回给你审阅：",
        approval: {
          id: "apr-codex-1",
          kind: "delegate_codex",
          title: "委派外部 Agent 执行",
          target: "Codex CLI（本地工作区只读）",
          scope: "仅发送下方摘录，不自动改写仓库代码",
          summary: "基于《任务列表接口重构》现状，生成分阶段改造步骤与回归测试清单。",
          status: "pending",
          wikiDocId: "doc-api",
          payloadPreview: `目标：为任务列表接口补充游标分页并拆分状态筛选查询。
约束：保持现有 API 返回字段兼容，给出 3 步可回滚的迁移顺序与单测验证点。`,
          resultDraft: `### Codex 返回草稿：分步改造清单

1. **数据库索引与游标字段**：为 \`(status, updated_at, id)\` 建联合索引，兼容旧版 \`offset\` 参数。
2. **查询层拆分**：把过滤条件抽离为独立 QueryBuilder，避免单条动态 SQL 拼接。
3. **灰度与回归验证**：保留旧接口 1 个版本做结果对比，补充边界分页单测（空列表、最后一页、并发更新）。`,
        },
      },
    ],
  },
  {
    id: "sess-prob",
    title: "概率论复习",
    updatedAt: "14:20",
    linkedDocId: "doc-prob",
    messages: [
      {
        id: "msg-5",
        role: "user",
        time: "14:20",
        dayLabel: "今天",
        text: "掷一次骰子，已知点数是偶数，点数大于 3 的概率我算的是 1/2，哪里错了？",
      },
      {
        id: "msg-6",
        role: "assistant",
        time: "14:20",
        steps: [
          { id: "s7", label: "读取考试记忆", detail: "概率论考试（12 月 18 日）", status: "done" },
          { id: "s8", label: "对照只读课堂原稿", detail: "Obsidian/概率论课堂原稿.md", status: "done" },
        ],
        text: "错在**没有缩小样本空间**：已知是偶数时，总可能只剩 `{2, 4, 6}` 共 3 种，其中大于 3 的有 `{4, 6}` 共 2 种，所以答案是 **2/3**。",
        memoryNotice: {
          label: "已自动记入记忆：条件概率样本空间易错点",
          memoryId: "mem-prob",
        },
      },
    ],
  },
];

export const INITIAL_MESSAGES: AgentMessage[] = INITIAL_SESSIONS[0].messages;

export const INITIAL_OBSERVATION_SOURCES: ObservationSource[] = [
  {
    id: "obs-browser",
    name: "活跃网页标题与 URL（macOS 原生，无插件）",
    desc: "仅通过系统 API 读标题与域名，绝不读取网页正文或表单，不上传原始浏览历史",
    enabled: false,
  },
  {
    id: "obs-editor",
    name: "代码编辑器活跃项目（macOS 原生）",
    desc: "识别当前正在写的仓库，方便布丁在不打断你写代码时接住上下文",
    enabled: false,
  },
  {
    id: "obs-clipboard",
    name: "主动复制的报错/链接线索",
    desc: "仅在检测到报错堆栈时在桌面伙伴轻提示一次，忽略后不再追问",
    enabled: false,
  },
];

export const INITIAL_TOOLS: ToolConnection[] = [
  {
    id: "tool-codex",
    name: "Codex",
    role: "外部编程 Agent 委派",
    permission: "每次外发前预览确认 · 结果先存草稿",
    connected: true,
  },
  {
    id: "tool-obsidian",
    name: "Obsidian Vault",
    role: "双向知识库读写",
    permission: "仅写 Pudding/ 目录 · 冲突不覆盖",
    connected: true,
  },
  {
    id: "tool-calendar",
    name: "系统日历",
    role: "读取忙闲与创建提醒",
    permission: "只读已授权 · 写入需确认",
    connected: true,
  },
  {
    id: "tool-fs",
    name: "本地工作区文件",
    role: "多模态文件/截图解析",
    permission: "仅读取你主动拖入的文件",
    connected: true,
  },
];

export const INITIAL_JOBS: ScheduledJob[] = [
  {
    id: "job-1",
    title: "概率论考前 1 天错题提醒",
    cadence: "12 月 17 日 20:00 · 仅提醒一次",
    status: "active",
    lastRun: "待触发",
  },
  {
    id: "job-2",
    title: "周末海边出发前检查清单",
    cadence: "12 月 18 日 19:00 · 仅提醒一次",
    status: "active",
    lastRun: "待触发",
  },
];
