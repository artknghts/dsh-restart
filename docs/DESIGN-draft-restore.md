# 重启后把接续内容回填进输入框（设计稿 · 未实现）

状态：设计分支，代码在 `feat/restore-draft`；`main` 保持「不回填」的当前行为。

## 为什么要做

重启之后新会话会自己读 `restart-pending.json` / `AGENTS.md`，但**输入框是空的**：用户还得自己敲一句「继续」。如果能由插件把接续内容写进草稿，重启后按一下回车就能接着干。

注意适用范围（用户 2026-12-05 的判断）：客户端自己的草稿恢复**只在「输入了但没发出去」时才有价值**；一旦调用过 `restart_dsh`，那一轮的输入已经进对话记录了，恢复旧草稿没有意义。所以本功能的原则是**覆盖**，不是追加。

## 三种模式（配置项 `restoreDraft`，默认 `off`）

| 值 | 行为 |
|---|---|
| `off` | 不碰输入框，完全交给宿主自己的草稿恢复（= 现在 `main` 的行为） |
| `light` | 只写一行摘要，例如 `继续：验 0.3.11 与推 GitHub`；全文仍留在 `restart-pending.json` 里由 agent 自己读 |
| `full` | 把接续正文整段写进草稿；重启后直接回车，agent 读到的就是完整交代 |

配置落在插件设置页（与 `bili_config` 那类 schema 同一套机制）。

## 做什么

1. **node 半**：加一个只读接口 `GET /dsh-restart/pending`，返回 `{ hasPending, reason, createdAt, text, summary }`；`summary` 取接续正文的第一行。
2. **客户端半**：会话挂载后 fetch 该接口；`hasPending` 为真且模式不是 `off` 时，把 `summary`（light）或 `text`（full）写进输入框草稿。
3. `dsh.plugin.json` 增加 client 入口；插件从「纯 node」变成两半。

## 怎么写进输入框（有现成证据）

宿主没有公开的「设置草稿」工具，但客户端内部有门面，别的插件已经在用：

`D:\.dsh\profiles\desktop\node_modules\dsh-better-sidebar\src\client\conversation-draft.ts`

```ts
const actx = ctx.sessions.scope(sessionId)
const conversation = ctx.get('conversation')
const input = conversation.input.for(actx)
input.setDraft(text)                       // 第 308 行：整段按字符串重建草稿
```

同文件第 205 行还有一条备用路径：`actxEmit.emit('slash/input-insert-text', ...)`。草稿里已有 chip / 斜杠命令时**不能**用 `setDraft`（会把 chip 摊平成纯文本），这种情况直接降级为 `off`。

## 风险

- 依赖宿主内部 API（`conversation.input.setDraft`、`conversation` 服务名）；DSH 升级改名会失效。失效时要能静默降级到 `off`，不能把会话搞坏。
- 与宿主自己的草稿恢复存在竞争：宿主先恢复旧草稿，插件后写覆盖 —— 这是设计意图，但要保证插件写在宿主恢复之后（挂在会话挂载后的下一帧）。
- 写进草稿的文本会成为「用户的话」：`full` 模式下如果接续里带指令口吻，等于替用户下指令。所以 `full` 默认关闭，且内容只来自 `restart-pending.json`（本来就是给下一个会话说的话）。

## 验证

1. `off`：重启后输入框保持宿主恢复的样子，插件零写入。
2. `light`：输入框只有一行摘要，回车后 agent 需自己 `pending_read`。
3. `full`：输入框是完整接续，回车后 agent 无需再读文件即可继续。
4. 三种模式都不影响重启链路本身（前摇 10s / 后摇 20s）。

## 版本

目标 `0.4.0`。落地前 `main` 不引入客户端半。