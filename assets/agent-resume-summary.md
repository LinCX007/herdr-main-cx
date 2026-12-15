# Herdr Agent 重启恢复方案（agent-resume）

日期：2026-12-15　｜　提交：`fbac39b`（私有仓库 `LinCX007/herdr-main-cx`）

## 1. 需求

在 Herdr 里创建的 Claude Code Agent，电脑重启后就消失了。希望 Agent 能像别人那样常驻在 Space 里。

## 2. 根因

Herdr 的终端由 herdr-core（`hc`）托管，它本身也是电脑上的进程。重启会杀掉所有终端进程，Herdr 只保留 Space、Tab 和分屏结构。丢失的终端会在原文件夹里重开一个空 shell，终端地址不变，但原来的命令不会再运行。

**进程无法跨重启保留，只能恢复会话。**

## 3. 方案选择

| 方案 | 做法 | 结论 |
|---|---|---|
| 1 | 记录"终端 → 会话 ID"，精确恢复 | **采用** |
| 2 | 每个 pane 都执行 `claude --continue` | 同一文件夹里有多个 Agent 时会恢复成同一个会话，未采用 |
| 3 | 逐个手动选择会话 | 太繁琐，未采用 |

你的 Space 里常有多个 Agent，可能在同一个文件夹里，所以选了方案 1。当前只支持 Claude Code，其他类型 Agent 以后再加。

### 成本说明

- hook 和记录文件不消耗 token，恢复本身也不调用模型。
- 唯一的实际成本：恢复后发第一条消息时，提示词缓存已过期，整段历史按未缓存价格重新计一次输入。会话越长，这一次越贵。
- 所以面板不会自动发送，由你逐个点击；会话很长时，可以先 `/compact` 或开新会话。

## 4. 实现

```
Claude 会话启动
   │ SessionStart hook（~/.claude/settings.json）
   ▼
record-session.mjs ── 读取环境变量 HC_TERMINAL_ID（终端地址）
   │ 写入
   ▼
data/agent-resume/claude-sessions.json   { 终端: {session_id, cwd, ...} }

重启后 → 终端变回空 shell
   │ alt-shift-r 或命令面板 "Resume Claude sessions"
   ▼
面板列出"有记录的空 shell" → 点 Resume / Resume all
   │ hc send
   ▼
shell 中执行：claude --resume <session_id>
```

### 文件

| 路径 | 作用 |
|---|---|
| `mods/agent-resume/lib.mjs` | 纯逻辑：生成记录、更新记录、生成恢复命令、筛选候选终端 |
| `mods/agent-resume/record-session.mjs` | SessionStart hook，写入记录文件 |
| `mods/agent-resume/main.js` | 恢复面板（对话框） |
| `mods/agent-resume/lib.test.mjs` | 5 项单元测试 |
| `mods/agent-resume/mod.json` | 命令面板入口与对话框尺寸 |
| `keys.json` | 新增快捷键 `alt-shift-r` |
| `.gitignore` | 新增 `!/mods/agent-resume/`，让另一台电脑同步到该 mod |
| `~/.claude/settings.json` | 新增 SessionStart hook（由安装脚本添加，备份为 `settings.json.bak-agent-resume`） |

### 设计要点

- **每个终端独立记录**：以终端地址为键，同一文件夹里的多个 Agent 各自恢复自己的会话。
- **工作目录**：如果 shell 当前文件夹与会话记录的文件夹不同，恢复命令会先 `Set-Location` 再 `claude --resume`，因为 Claude 按文件夹查找会话。
- **安全**：session ID 必须符合 UUID 格式才会被发送；终端 ID 只允许字母、数字、下划线和连字符；记录超过 30 天自动清理。
- **hook 不干扰会话**：任何错误都被吞掉，永远以 0 退出，也不向 stdout 输出（SessionStart 的输出会被送给模型）。
- **候选终端**：只列出状态为 live、当前程序是普通 shell、且有记录的终端。

## 5. 使用方法

1. 正常使用 Claude Code。每次会话启动或恢复，hook 自动记录。
2. 重启电脑后打开 Herdr，按 `alt-shift-r`（或命令面板搜索 "Resume Claude sessions"）。
3. 在面板里逐个点 **Resume**，或点 **Resume all**。

### 在另一台电脑上启用

1. 运行 `sync/sync.ps1` 拉取更新。
2. 安装 hook：运行 `node C:\Users\LinCX\.config\herdr-app\.temp\add-resume-hook.mjs`。该脚本在 `.temp` 里，不会被同步，需要复制过去，或重新生成。脚本幂等，运行前会备份设置文件。

## 6. 验证状态

| 项目 | 状态 |
|---|---|
| 逻辑单元测试（5 项） | 通过 |
| hook 记录（真实会话） | 通过，终端 `t22` 被记录 |
| 面板显示 | 通过，已截图确认 |
| 点击 Resume 后恢复原会话 | 通过，对话历史保留，记录的 `source` 变为 `resume` |
| 真正重启电脑后的表现 | **未验证** |
| "Resume all" 同时恢复多个 | **未验证** |

## 7. 已知限制

- 恢复的是对话，不是环境。重启前正在运行的命令或服务不会回来。
- hook 只在新会话启动或恢复时触发，安装 hook 之前启动的会话没有记录。
- 没有检查会话文件是否还存在；缺失时 `claude --resume` 会自己报错。
- 目前只支持 Claude Code。其他 Agent（Codex、Gemini CLI 等）需要各自的 hook 和恢复命令。
- 依赖"重启后终端地址保持不变"（Herdr 文档如此说明），尚未在真实重启中确认。

## 8. 下一步

重启电脑后按 `alt-shift-r`，确认所有被记录的终端都出现；同时测试 Resume all。如果面板为空或恢复失败，查看 `data/agent-resume/claude-sessions.json` 是否有记录，并用 `hc ls --json` 对比终端地址是否变化。
