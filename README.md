# dsh-restart

让 DSH 自己重启自己。命令行工具卡死、插件刚装好需要重新加载的时候，不必再手动关窗口。

给 DSH 注册一个工具 `restart_dsh`。模型（或你自己在对话里）调用它之后：

1. 关闭当前 DSH 窗口（先礼后兵：等 20 秒不退才强杀）；
2. **确认进程真的全部退出**（避免新旧两个实例抢单例锁、弹空对话框）；
3. 用 Windows 计划任务在 `delaySeconds` 秒后把 DSH 重新拉起来，并且通过 `explorer.exe` 启动，让它不继承任何控制台窗口。

## 为什么值得单独做一个

DSH 目前没有 `--quit` 也没有本机 IPC 退出通道（我是把 `app.asar` 里的字符串翻了一遍确认的）。能优雅退出的正门只有托盘菜单里的"退出"。所以"重启"这件事只能由插件自己：先关窗、必要时强杀、再用计划任务兜底拉起。这个功能很基础，但确实没人做。

## 安装

```powershell
# 在你的 DSH profile 目录里（例如 D:\.dsh\profiles\desktop）
npm install github:<你的用户名>/dsh-restart --save-exact --legacy-peer-deps
```

然后把 `dsh-restart` 加进该 profile `package.json` 的 `dsh.profile.bundles`，重启 DSH 一次。

## 用法

对话里直接说「重启一下」，模型会调用 `restart_dsh`；也可以显式指定：

- `delaySeconds`：延迟多少秒（默认 30，范围 5–300）
- `reason`：写进日志的原因

⚠️ 这是"自杀式"动作：调用之后本回合会被强制结束，没落盘的结论会丢。所以它只应该作为**一轮的最后一步**调用——先把话说完、把状态写进文件，再调。

## 日志

`$DSH_HOME\restart-dsh.log`（默认 `%USERPROFILE%\.dsh\restart-dsh.log`）。插件、restart.ps1、relaunch.ps1 都写这一份：`apply()` / `注册成功` / `turn-stopping 到达` / `触发重启` / `收到重启请求` / `[relaunch]` 都在里面，按时间顺序看就能判断重启是谁触发的、走到哪一步。

## 已知限制

- 仅 Windows（依赖 PowerShell 与计划任务）。
- 如果 DSH 在 20 秒内不肯优雅退出，会被强杀；Electron 被强杀时可能弹出错误对话框（这是 Electron 的行为，不是本插件能控制的）。
- 默认的可执行文件路径是 `D:\deepseek H\DeepSeek Harness.exe`，装在别处请改 `scripts/relaunch.ps1`。

## 许可

MIT
---

## 重启后自动继续（v0.2.0）

estart_dsh 多了一个可选参数 \pending\：把"重启后要接着做的事"写下来。

\\\js
restart_dsh({
  reason: '装完新插件需要重载',
  pending: '1) 检查 xxx 是否加载 2) 跑一次 yyy 验证',
})
\\\

写入后：

- 记录保存到 \<DSH_HOME>/restart-pending.json\（6 小时内有效，超时视为过期）；
- 同一段内容会被写进该工作区 \AGENTS.md\ 顶部的标记块（\<!-- dsh-restart:pending:begin -->\ … \nd\\），
  新会话一进这个工作区就会读到；
- 重启后由 \pending_read\ 读出全文，\pending_read({clear:true})\ 或 \pending_clear\ 清除（同时删掉 AGENTS.md 里那段）。

设计取舍：没有做"自动重放对话"。重放需要宿主提供"以某会话继续"的接口，插件层拿不到；
而一段人/模型都看得懂的待执行 + 工作区可见的注入点，是能在插件层可靠做到的最小闭环。

## v0.3.0 变更：重启改在回合结束时触发

- restart_dsh 不再直接定时，只做武装（armed）。真正的重启在 agent/turn-stopping 后 5 秒执行，所以回复能正常发出。
- 调用前必须过三项确认（dataSaved / outputDone / pendingWritten 全为 true），否则直接拒绝并列出清单。
- pending_clear 可撤销未触发的武装。

