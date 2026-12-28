# dsh-restart-relay

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-red.svg)](https://github.com/artknghts/dsh-restart/blob/main/LICENSE)

> 展示名是 **dsh-restart-relay**（重启 + 接续接力）。仓库和 npm 安装名仍是 `dsh-restart`——不改名是为了不打断已经装好的用户和投稿条目。

让 DSH 自己重启自己，并把这一轮没说完的话交到下一轮。命令行工具卡死、插件刚装好需要重新加载的时候，不必再手动关窗口。

Let DSH restart itself. When a command gets stuck or a freshly installed plugin needs a reload, there is no need to close the window by hand.

给 DSH 注册一个工具 `restart_dsh`。调用它之后：

1. **调用只做“武装”**，真正的动作要等本回合结束（`agent/turn-stopping`）才开始——所以这一轮的回复能完整发出来，不会半路被掐；
2. 回合结束后等 **10 秒前摇**，再请求关闭当前 DSH 窗口（先礼后兵：5 秒不肯退才强杀）；
3. **确认进程真的全部退出**（避免新旧两个实例抢单例锁、弹空对话框）；
4. 再等 **20 秒后摇**，用 Windows 计划任务把 DSH 重新拉起来，并且通过 `explorer.exe` 启动，让它不继承任何控制台窗口。

## 和同类插件的区别

DSH 目前没有 `--quit` 也没有本机 IPC 退出通道（我是把 `app.asar` 里的字符串翻了一遍确认的）。能优雅退出的正门只有托盘菜单里的"退出"。所以"重启"这件事只能由插件自己：先关窗、必要时强杀、再用计划任务兜底拉起。

市面上已经有几个同名插件（网页端按钮、桌面端确认框、启动回滚守护等），**它们大多不做接续**。这个插件的不同点只有三条：

1. **重启走 Windows 计划任务**，不依赖常驻 launcher 活着——DSH 整个进程树被杀了也能被拉起来；
2. **接续是文件**：写进 `AGENTS.md` 和输入框草稿，人和模型都看得见，不依赖"会话恢复成功"这类前提；
3. **另有脚本版**：工具加载不上（插件没加载、宿主管不了）时，还能直接用一行命令越过 DSH 兜底重启。

## 安装

```powershell
# 在你的 DSH profile 目录里（例如 D:\.dsh\profiles\desktop）
npm install github:artknghts/dsh-restart --save-exact --legacy-peer-deps
```

然后把 `dsh-restart` 加进该 profile `package.json` 的 `dsh.profile.bundles`，重启 DSH 一次。

> **注意：装完（或改完插件代码）要重启 DSH 才生效** —— 工具是插件加载时注册的。重启后对已有会话同样生效，不必另开会话。只看「注册表回读 7 个、含自身=true」，就能确认装上了。

## 卸载

四步，缺一步都会留残留（残留最典型的症状是：DSH 每次启动都自动重启一次，或者重启完成后弹一个空对话框）。

```powershell
# 1) 从插件的加载清单里摘掉（profile 的 package.json，dsh.profile.bundles 数组里删这一项）
#    然后卸包
cd D:\.dsh\profiles\desktop
npm uninstall dsh-restart

# 2) 删掉可能残留的一次性拉起任务
schtasks /Delete /TN DshRelaunchOnce /F 2>$null

# 3) 删接续记录和日志
Remove-Item "$env:DSH_HOME\restart-pending.json" -Force -ErrorAction SilentlyContinue
Remove-Item "$env:DSH_HOME\restart-dsh.log" -Force -ErrorAction SilentlyContinue

# 4) 清理工作区 AGENTS.md 里的标记块
#    文件里 <!-- dsh-restart:pending:begin --> 到 <!-- dsh-restart:pending:end --> 之间的内容整段删掉
```

卸载后重启一次 DSH，`restart_dsh` 就不再注册（工具是插件加载时注册的，不重启它也还在内存里）。
## 脚本版（不装插件）

仓库里的 `scripts/` 就是完整实现，可以直接拿来用。适合两种人：不想装插件、只想在终端敲一条；以及**插件加载不了的时候**——脚本版不依赖工具表。

装了插件的话，设置页「脚本版」一行有「生成」「覆盖」「读取」三个按钮：生成按当前设置写一个脚本到 `$DSH_HOME\restart-dsh\scripts\`；覆盖用当前设置覆盖你选中的那个脚本（保留文件名）；读取反过来，读你选中的脚本的设置并应用到面板。插件每次启动也会自动同步一遍，升级后脚本版跟着升级。

关于脚本版，有三点需要知道：

1. 它主要用在**对话加载不了工具**的时候，让对话能越过 DSH 的兜底直接用（脚本不依赖工具表，终端敲一条就能重启）。
2. 「覆盖」是为了在**保留脚本文件名称**的前提下生成新脚本——比如你已经在别处贴着 `restart-dsh.ps1` 这个名字调用它。
3. 工作票机制暂时无法跨对话生效：多个对话同时进行时，可能出现对话 A 发出重启指令、对话 B 被掐断的情况，使用时请留意。

```powershell
# 只重启
.\scripts\restart-dsh.ps1 -Reason "装了新插件要重载"

# 顺手留一句接续，重启后自己看一眼
.\scripts\restart-dsh.ps1 -Reason "继续干活" -Pending "1) 看日志 2) 跑一次验收"

# 前摇想短一点
.\scripts\restart-dsh.ps1 -Reason "立刻" -PreDelay 0 -PostDelay 25
```

接续记录也能单独读写（和插件版同一套目录、同一份配置，两边互相看得见）：

```powershell
.\scripts\restart-dsh.ps1 -List            # 列热备 + 冷备
.\scripts\restart-dsh.ps1 -Read            # 读热备（超时的已自动转冷备）
.\scripts\restart-dsh.ps1 -Read -Cold      # 读冷备（用户明确要求时才用）
.\scripts\restart-dsh.ps1 -Read -Clear     # 读出来并清掉，顺带清工作区 AGENTS.md 标记块
.\scripts\restart-dsh.ps1 -Clear -All      # 清全部热备（只清当前工作区就去掉 -All）
.\scripts\restart-dsh.ps1 -Clear -ColdOnly # 清全部冷备
.\scripts\restart-dsh.ps1 -WriteOnly -Pending "..."   # 只写接续，不重启
```

双击或批处理就用 `scripts\restart-dsh.cmd`，参数一样。

⚠️ **设置面板只对插件版有效。** 脚本版没有面板，节奏、路径、接续时长只能手改配置文件（下一节）或在命令行传参。另外两点差异：

- 脚本版写接续时**会**注入工作区 `AGENTS.md`（0.9.5 起，规则与插件版相同：热备注入，转冷备时删块），但不会替新会话做回填；
- 脚本版日志里会多一行「提醒：本次不是工作票」，因为手工跑没人替你签「回复已发完」。

⚠️ **`scripts/*.ps1` 必须保存成 UTF-8 带 BOM**。Windows PowerShell 5.1 按本机代码页读没有 BOM 的脚本，中文注释会被读成乱码，严重时直接语法错误跑不起来。改脚本的编辑器如果会去掉 BOM，记得改回来（`.cmd` 保持纯 ASCII，不要加 BOM）。

⚠️ 直接跑 `.ps1` 时如果提示「not digitally signed」，是系统的执行策略挡的：用 `powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\restart-dsh.ps1 -List`，或者双击 `restart-dsh.cmd`（它已经带了这个参数）。

## 配置文件

`$DSH_HOME\restart-dsh\config.json`（默认 `%USERPROFILE%\.dsh\dsh-restart.config.json`）。文件不存在就用内置默认值；存在则按字段覆盖，写坏的字段会被忽略并回落到默认值。

```json
{
  "preDelaySec": 10,
  "relaunchDelaySec": 20,
  "gracefulWaitSec": 5,
  "restoreDraft": "light",
  "restoreDefaultText": "已重启",
  "autoSubmit": "on",
  "autoSubmitValleyOnly": "on",
  "noonValley": "on",
  "nightValley": "on",
  "budgetYuan": 20,
  "costPerRoundYuan": 0.5,
  "balanceYuan": 20,
  "lowBalanceStopYuan": 3,
  "pendingTtlMinutes": 30,
  "coldKeepDays": 7,
  "coldWakePhrases": "读取接续文件",
  "pricingMode": "auto",
  "peakInputPerM": 2,
  "peakCacheReadPerM": 0.04,
  "peakOutputPerM": 8,
  "offPeakInputPerM": 1,
  "offPeakCacheReadPerM": 0.02,
  "offPeakOutputPerM": 4,
  "exePath": "D:\\deepseek H\\DeepSeek Harness.exe",
  "pendingPath": ""
}
```

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `preDelaySec` | 10 | 前摇：回复发完之后等多久再关进程 |
| `relaunchDelaySec` | 20 | 后摇：进程死透之后隔多久拉起 |
| `gracefulWaitSec` | 5 | 关窗请求发出后等多久，还不退就强杀 |
| `restoreDraft` | `light` | 接续文件回填强度：`off`（不回填）/ `default`（固定文本回填：写 `restoreDefaultText`）/ `light`（轻量回填：框里已有字就跳过）/ `full`（全量回填：覆盖整框）。**0.4.0 起生效；0.6.1 把「默认值回填」改名为「固定文本回填」**。注意 `off` 只是不往框里写，接续文件照样会被读出来（`pending_read` 还能看到） |
| `restoreDefaultText` | `已重启` | 选 `default` 档时写进框里的那句话 |
| `pendingTtlMinutes` | 30 | 热备时长（分钟）：这段时间内，不管回填档是什么都会读这条接续；超时自动转冷备。默认 30 分钟，可填小数 |
| `coldKeepDays` | 7 | 冷备保留天数：热备超时后转冷备，保留这么多天；**每天首次运行删除超时冷备**。冷备**不会**主动读，要用唤醒词（见 `coldWakePhrases`） |
| `coldWakePhrases` | `读取接续文件` | 冷备唤醒词：在输入框里打这句，插件就去找**本会话**还没删除的冷备，把正文写进框里。多个用逗号隔开。**0.10.0 起** |
| `autoSubmit` | `on` | 回填之后自动敲回车把内容发出去：`off` / `on`。**0.4.1 起生效**；**0.10.2 起默认开**，没勾时面板上从「仅谷时自动发送」到「自动发送限额」都不可改。开了以后有防循环闸：每小时最多自动发几次、同样内容至少间隔几小时，触发时只记 `DSHRESTART_SUBMIT_SKIP` 不发送。**0.10.1 起**由 `guardMaxPerHour` / `guardSameContentHours` 控制，面板上有两个输入框和 5 个按钮（默认「宽松」= 12 次/6 小时）；点按钮会同时改两个数 |
| `autoSubmitValleyOnly` | `on` | 仅谷时自动发送：`on` 时只在谷时自动发送。峰时 = 工作日 09:00-12:00 与 14:00-18:00；午间 12:00-14:00、18:00 之后、整个周末都算谷时（与 `dsh-bili-scroll` 的峰谷口径一致）。**0.6.0 起，0.6.1 修正口径；0.10.9 起默认开** |
| `noonValley` | `on` | 中午谷时（12:00-14:00）是否算谷时。**0.7.0 起** |
| `nightValley` | `on` | 夜间谷时（18:00-09:00）是否算谷时。**0.7.0 起** |
| `budgetYuan` | 0 | 总开销上限（元）：0 = 不限。**0.10.0 起按会话算**：从你最后一次亲手输入开始累计，再说话就重新计；超了记 `BUDGET_STOP` |
| `costPerRoundYuan` | 0.5 | 只在**认不出模型官方价**时兜底（元/轮）。面板上已经没有这个输入框了 |
| `usageRounds` | 5 | 口径为「取最近 N 轮」时用几轮（1–50）。**0.9.8 起** |


| `pricingMode` | `auto` | `auto` = 按当前模型查官方价表（内置 + 文档抓取，6 小时缓存）；`manual` = 用下面六个单价。**0.10.0 起** |
| `peakInputPerM` / `peakCacheReadPerM` / `peakOutputPerM` | 2 / 0.04 / 8 | 峰时单价（元/百万 token，输入未命中 / 缓存命中 / 输出），默认是 `deepseek-flash` 的官方价 |
| `offPeakInputPerM` / `offPeakCacheReadPerM` / `offPeakOutputPerM` | 1 / 0.02 / 4 | 谷时单价，同上。峰时 = 北京周一至周五 9:00-12:00、14:00-18:00，其余算谷时（节假日没有表，只按周末算谷） |
| `balanceYuan` | 0 | 当前余额（元）。**0.7.0 起**面板上可以点「读取」自动取（先走 API key，再走账号服务），读不到仍可手填。 |
| `lowBalanceStopYuan` | 0 | 低余额停止阈值（元）：余额 ≤ 阈值就停自动发送，0 = 关。**0.6.0 起** |
| `guardMaxPerHour` | 12 | 每小时最多自动发送几次，0 = 不限。**0.10.1 起** |
| `guardSameContentHours` | 6 | 同样内容至少间隔几小时才再发，0 = 不限。**0.10.1 起** |
| `guardLevel` | `loose` | 只是面板按钮的高亮状态：`loose` 12/6、`standard` 6/12、`strict` 3/24、`none` 0/0、`custom` 手动改过。真正生效的是上面两个数 |
| `offPeakEnabled` | `off` | 低价时段的开关（只在「非 DeepSeek 模型」勾选后出现）。`on` 时用下面的自定义时段判断谷时 |
| `offPeakStart` / `offPeakEnd` | `22:00` / `08:00` | 低价时段起止（HH:MM），跨零点自动算（22:00→08:00 表示夜里整段） |
| `exePath` | 见默认 | 拉起的可执行文件；装在别处改这里，不必再改 `relaunch.ps1` |
| `pendingPath` | 空 | 接续记录放哪（目录）；空 = `$DSH_HOME\restart-dsh\pending`，相对路径按 `$DSH_HOME` 解析。**0.9.0 起按会话分文件**：热备在 `pending\hot\`，冷备在 `pending\cold\`，旧的单文件 `restart-pending.json` 会自动迁进 `hot\` |

工具版和脚本版读同一份文件：手改一次两边都生效。
## 用法

对话里直接说「重启一下」，模型会调用 `restart_dsh`。参数：

- `dataSaved` / `outputDone` / `pendingWritten`：**三项必须全为 `true`**，否则直接拒绝并列出缺哪项。这是一张工作票，由调用者自检后签字——三项本来就是“判断过并确认”，不是机器替你核对事实：
  - `dataSaved`：要交付的东西都已落盘（本次无需落盘也签 true）
  - `outputDone`：这一轮要说的话已写完（重启会掐断未发出的回复）
  - `pendingWritten`：已经判断过要不要留接续记录，需要就写了、不需要也算签过
- `pending`：可选的接续内容。写了就落盘并在重启后注入新会话；留空则**不写接续记录**——重启后没有东西可回填，也不会自动执行（1.2.3 起；之前会写一条「本次重启：判定无需接续」的占位记录，已取消）。留空时还会顺手清掉这个会话遗留的旧热备。
- `autoExecute`：可选，工作票第 4 项——本次重启后要不要自动执行接续。`false` = 只回填到输入框、不自动发送（即使用户设置页开着「自动发送」）；不填 / `true` = 跟随设置页 `autoSubmit`。只有写了 `pending` 才有效。值写进接续记录的 `autoExecute` 字段，客户端以记录为准（`GET /dsh-restart/pending` 快照里的 `pendingAutoExecute`）。
- `reason`：写进日志的重启原因。
- `cwd`：接续记录注入哪个工作区的 `AGENTS.md`，默认取调用者所在会话的工作区。

前后摇默认 **10 秒 / 20 秒**；0.3.11 起可在配置文件里改，工具调用不再开放 `delaySeconds` 参数（早期版本有，现已去掉）。**图形化设置面板排在 0.4.x**（面板里还会有回填强度、pending 存放位置、pending 自动清除时长）。

**这是“自杀式”动作**：调用之后本回合会被强制结束，没落盘的结论会丢。所以它只应该作为**一轮的最后一步**调用——先把话说完、把状态写进文件，再调。反悔可以在回合结束前调用 `pending_clear` 撤销武装。

## 重启后自动继续

`restart_dsh` 的 `pending` 参数把“重启后要接着做的事”写下来：

```js
restart_dsh({
  dataSaved: true,
  outputDone: true,
  pendingWritten: true,
  reason: '装完新插件需要重载',
  pending: '1) 检查 xxx 是否加载 2) 跑一次 yyy 验证',
})
```

写入后：

- 记录按会话分文件落到 `$DSH_HOME\restart-dsh\pending\hot\<会话>.json`（拿不到会话 id 时按工作区路径取键）；
- **热备默认 30 分钟**：没超时，不管回填档是 `off` 还是 `full`，这条都会被读（`AGENTS.md` 注入 + `pending_read`）；
- 超时后自动搬进 `pending\cold\`，默认留 7 天，每天首次运行清一次过期的——冷备**不会自动读**，只有你在对话里明确说「读取接续文件」，模型才会 `pending_read({cold:true})` 去读；
- 同一段内容会被写进该工作区 `AGENTS.md` 顶部的标记块（`<!-- dsh-restart:pending:begin -->` … `<!-- dsh-restart:pending:end -->`），多会话的记录合并成一块，新会话一进这个工作区就会读到；
- 重启后由 `pending_read` 读出全文；`pending_read({clear:true})` 或 `pending_clear` 清除（同时删掉 `AGENTS.md` 里那段）。

设计取舍：没有做“自动重放对话”。重放需要宿主提供“以某会话继续”的接口，插件层拿不到；而一段人/模型都看得懂的待执行 + 工作区可见的注入点，是能在插件层可靠做到的最小闭环。

### 把接续写回输入框（0.4.0）

- 插件的客户端半（`lib/client.js`，跑在渲染进程）在界面起来后调 `GET /dsh-restart/pending` 取接续，等输入框就绪再把文本插进去；
- 强度由 `restoreDraft` 决定：`off` 不写、`light` 只在框是空的时候写（不覆盖你正在打的字）、`full` 覆盖整框；
- 写成功后会 `POST /dsh-restart/pending {consume:true}` 通知 node 半把记录和 `AGENTS.md` 标记块清掉，避免每次重启都重复填同一段；
- 结果记在渲染进程 localStorage 的 `dsh-restart:restore`：`DSHRESTART_RESTORE_OK` / `_SKIP` / `_FAIL` 加原因和时间，出问题先看它；
- 重启后你会发现框里已经躺好那段字，看一眼、按回车就接上了。

实现上写的是「插入当前打开的输入框」，没用宿主的内部草稿接口。取舍：内部接口（`conversation.input.for(actx).setDraft`）要会话 id，插件层拿不到「当前会话」；插入法不需要 id，代价是框里已有 chip 或附件时 `full` 会整框重写。

## 可选补充：红绿灯（dsh-bili-light）

红绿灯是**另一个仓库、另一个插件**：[dsh-bili-light](https://github.com/artknghts/dsh-bili-light)。它跟 dsh-restart 分开装（同一个 profile 里各自是独立的 bundle），两边不互相引用代码、package.json 也不互相依赖。它依赖的是 billion-context 的压缩代理。

- **它干什么**：每 5 秒探一次压缩代理的 `/__bili/health`，在输入框工具栏显示一颗红绿灯，并把状态写到 `$DSH_HOME\bili-light\state.json`（`$DSH_HOME` 默认 `%USERPROFILE%\.dsh`）。
- **dsh-restart 怎么用**：1.2.0 起，接续自动发送前先读这个状态文件（`GET /dsh-restart/light`，读文件的是 `lib/light.mjs`）：`light === "green"` 且 `checking === false` 且 20 秒内更新过，才按回车发送；没绿就等，不绕过。状态文件不存在时按「未就绪」算。
- **装法**：跟 dsh-restart 一样单独装 `dsh-bili-light`，再加进 profile 的 `dsh.profile.bundles`。不装它：重启、回填、自动发送都照常（不看红绿灯）；装了它：自动发送前等绿灯就绪，没绿就等。

## 设置面板（1.0.1）

DSH 设置页左侧多一项「自动重启」，点开就是表单，不用手改 JSON：

- **前摇 / 后摇 / 体面等待**（秒）——10 / 20 / 5 是默认值
- **热备时长**（分钟）——默认 30；没超时的话不管回填档是什么都会读
- **冷备保留**（天）——默认 7；热备超时后转进冷备，**每天首次运行删除超时冷备**
- **冷备唤醒词**——默认「读取接续文件」；在输入框里打这句，插件就去找**本会话**还没删除的冷备并把正文写进框里（不发送）
- **回填强度**——`off` 不写回 / `light` 框里没字才写 / `full` 覆盖整框
- **自动发送**——回填后自动敲回车；默认开
- **仅谷时自动发送**——默认开；勾上后「中午谷时 / 夜间谷时」两个开关才出现
- **防循环**——「每小时最多发送 xx 次」+「发送同内容至少间隔 xx 小时」两个输入框（0 = 不限制），下面五个按钮一键套预设：宽松 12/6、标准 6/12、严格 3/24、不限制、自定义
- **单轮 token 开销预估 / 用量估算取**——按会话日志里最近 N 轮的真实 token 用量估算：告诉你取了几轮、平均多少 token、当前模型是谁。钱的部分不在这里显示，而是写进接续记录、跟本会话的限额比较。
- **非 DeepSeek 模型**（勾选）——勾上才出现**六个单价框**：峰时三个 + 谷时三个（元/百万 token，输入未命中 / 缓存命中 / 输出）。DeepSeek 模型不用填，价格按官方文档自动取；认不出的模型且没填价时按 0.5 元/轮兜底
- **总开销上限**（元）——**按会话绑定**，从你最后一次亲手输入开始累计，回到输入框再说话就重新计；`0` = 不限。**这是估算，不是账单**
- **接续存放路径**——留空就是默认的 `$DSH_HOME\restart-dsh\pending`（里面 `hot\` 热备、`cold\` 冷备）
- **脚本版**——「生成」把插件自带的脚本复制到 `$DSH_HOME\restart-dsh\scripts\`，「覆盖」按当前设置重写选中的脚本，「读取」读选中脚本的设置；不装 DSH 也能用；它和面板读写同一份配置、同一个接续目录
- **版本 + 检查更新**——显示当前版本。点「检查更新」读 GitHub 最新 release 对比：**有新版就直接发起更新**——下载压缩包、解压、校验包名/版本/必需文件、逐个替换插件文件；顺手点一下就完事，**更新完要重启 DSH 才生效**（面板下方会提示「更新成功：已从 vX 更新到 vY。重启 DSH 后生效」）。更新途中任何一步失败都不会动现有文件，提示里写明失败原因和手动下载地址。下载走三条路线兜底（release 附件 zip → codeload zipball → api zipball），解压走两条路线兜底（系统自带 `tar.exe` → PowerShell `Expand-Archive`）；本机比发布版新也会直说
- **★/☆ 去 GitHub 点星**——跳到仓库；已点星显示黄色实心 ★，没点或拿不到 GitHub 凭据时显示空心 ☆（不猜）

保存写进 `$DSH_HOME\restart-dsh\config.json`，和脚本版读的是同一份：**面板改完，脚本版立刻跟着变**。「读取」是反过来：它去问脚本版要「脚本实际读到的设置」，只更新前摇/后摇/体面等待/热备时长/冷备保留/接续路径这几项（插件专用的回填、自动发送、额度不动），所以手改 JSON、或者脚本和插件默认值不一致时，以脚本为准；这个按钮不写盘。按钮排里还有「打开接续文件夹」（直接开资源管理器到 `pending` 目录）和「恢复默认」。

生效时机：回填 / 自动发送 → 下一轮重启后立刻按新值跑；前摇 / 后摇 / 体面等待 → 下一次调用 `restart_dsh` 时读。面板本身改完不用重启 DSH（客户端会被热重挂），但**新装的第一版仍需重启一次**，让宿主把这一节注册进去。

## 日志

`$DSH_HOME\restart-dsh.log`（默认 `%USERPROFILE%\.dsh\restart-dsh.log`）。插件、`restart.ps1`、`relaunch.ps1` 都写这一份：`apply()` / `注册成功` / `turn-stopping 到达` / `触发重启` / `收到重启请求` / `[relaunch]` 都在里面，按时间顺序看就能判断重启是谁触发的、走到哪一步。

## 出问题先看这里

插件的所有动作都写进一份日志，**按时间顺序读日志就能定位断在哪一步**。先做这一件事：

```powershell
Get-Content "$env:DSH_HOME\restart-dsh.log" -Tail 40
```

正常的一次重启在日志里应该连着出现这六行（顺序固定）：

```
已注册工具 restart_dsh (v0.9.9)
turn-stopping 到达；armed=yes
触发重启（turn-stopping 钩子）
收到重启请求：前摇 10s / 后摇 20s，原因=...
请求优雅关闭 N 个进程
进程已全部退出
已登记一次性任务 DshRelaunchOnce
[relaunch] 由计划任务启动
```

对照断点查：

| 现象 | 断在哪 | 怎么办 |
|---|---|---|
| 看不到 `restart_dsh` 这个工具 | 插件没加载 | 看 profile `package.json` 的 `dsh.profile.bundles` 里有没有 `dsh-restart`；日志里应该有 `已注册工具` 与 `含自身=true`。装完/改完要**重启 DSH** 才注册 |
| 日志只有 `spawn 成功，子进程 pid=...`，紧接着 `restart.ps1 已退出 code=0`，之后什么都没有 | 脚本根本没跑起来 | v0.3.8 及更早的 bug：直接 detached 起 `powershell.exe`，PowerShell 5.1 在 `DETACHED_PROCESS` 下会秒退（退出码 0、零日志）。升级到 **0.3.9+** |
| 工具调用返回一片空白、没有回执 | 回执渲染 bug | v0.3.8 及更早：`render` 把参数当成了结果。升级到 **0.3.9+** |
| 日志出现 `缺少 -RelaunchScript，放弃` | 脚本是手工跑的，没带拉起脚本 | 正常现象——手工跑要自己加 `-RelaunchScript scripts\relaunch.ps1`。正式用法是调用 `restart_dsh` |
| 日志有 `收到重启请求` 但进程没关 | 关不掉 | 可能是权限不够（DSH 以管理员身份跑时普通 PowerShell 关不了），管理员权限手动退出一次 |
| 进程关了，但没再起来 | 拉起这一步失败 | 查任务：`schtasks /Query /TN DshRelaunchOnce /V /FO LIST`。最常见原因是 exe 路径不对——默认是 `D:\deepseek H\DeepSeek Harness.exe`；0.3.11 起改配置文件里的 `exePath` 即可，不必碰 `relaunch.ps1` |
| 重启后弹一个 Electron 错误对话框 | 5 秒内不肯优雅退出被强杀 | Electron 的行为，不是插件能控制的；0.3.11 起可用 `gracefulWaitSec` 放宽体面退出的等待时间 |
| 找不到日志文件 | `$DSH_HOME` 没设 | 没设时落到 `%USERPROFILE%\.dsh\restart-dsh.log`；插件与脚本都按 `$DSH_HOME` 定位，两边要一致 |
| 日志里中文全是乱码 | `.ps1` 编码不对 | 任何改动过的 `.ps1` 必须存成 **UTF-8 with BOM**，否则 PowerShell 5.1 按 ANSI 读 |

## 工作票怎么开火（1.1.0）

一次 `restart_dsh` 从签票到进程真正关掉，中间有四道关：

1. **本会话回合结束**（`agent/turn-stopping`，且事件里的会话就是签票的会话）——别的会话的 turn-stopping 一律不认。
2. **跨会话保活**：宿主有 `agents` 服务时，只要还有别的会话处在 `running`（回合进行中，含等审批/等回答），就等它空闲再走下一步；等的时候每 2 秒重试一次。拿不到 `agents` 服务时退回只认钩子（日志会写一行）。
3. **开火前体检**：① 本回合还有没返回结果的工具调用 → 暂缓；② 插件客户端上报输入框里有没发出去的草稿（10 秒内的心跳）→ 暂缓；③ 签票后新冒出来的子进程 → 暂缓。暂缓时每 2 秒重新体检，通过才继续。
4. **10 秒前摇 → 关进程 → 20 秒后摇 → 拉起**，由脚本完成。

兜底（`turn-stopping` 没来）：20 秒后只读**武装会话自己**的日志核对最终输出是否落盘，5 秒一轮、最多 10 分钟；等不到只撤武装、不杀进程。

**阶段计时**：每次开火时 node 侧写 `%DSH_HOME%\restart-dsh\last-cycle.json`（`stages` 记各时间点：armed / trigger / closeStart / allExited / taskRegistered / relaunchStart / appSeen / windowSeen / clientBoot / pendingInjected / autoSubmitted / apply…），脚本版和客户端半往同一个文件里补自己的时间点；日志里会打一行「阶段计时：前摇 X / 退出 Y / …」。下次启动（apply）时打一次「上次重启阶段计时汇总」。

**失败分支**：① 拉起后 60 秒还没见到 DSH 进程 → 记 failure（`launch`）、补拉一次；再没有就写 `%DSH_HOME%\restart-dsh\last-failure.txt`；② 进程起来了但 60 秒没窗口 → 记 failure（`window`）、补拉一次；仍无窗口 → 写 `last-failure.txt`；③ 重启后 90 秒接续还在热备里没被领走 → 记 failure（`pending`）并写日志——**内容没丢**，`AGENTS.md` 已注入，可用 `pending_read` / `pending_clear` 处理。

## 可选下载：engram 整理定时器体检（extras/）

仓库里的 `extras/engram-consolidation-check.mjs` 是**可选下载**，不在 npm 安装包里，也不随「生成 / 覆盖 / 读取」同步到 `restart-dsh\scripts\`。要用就从仓库拿（[raw 文件](https://raw.githubusercontent.com/artknghts/dsh-restart/main/extras/engram-consolidation-check.mjs)）。

它只回答一件事：如果现在重启 DSH，启动满 `consolidation.startupDelayMs`（本机是 10 分钟）后，`@kenz1117/dsh-engram` 的整理任务会真跑还是直接跳过。

```powershell
node extras/engram-consolidation-check.mjs          # 人看的结论
node extras/engram-consolidation-check.mjs --json   # 机器看的
```

- 只读：不改配置、不改库、不触发整理。需要 Node ≥ 22.5（DSH 自带的 Node 24 可以直接跑）。
- **只对 dsh-engram 的 `user.db` 整理定时器这一部分有效**；其它插件、其它数据库（shared / 项目库）不在范围内。
- 依据 dsh-engram 0.13.25 的代码：只有「上次整理（`op_log` 里 `op='consolidation'`）之后出现过内容变更类操作（write / update / forget 等）」时才会真跑，否则定时器到点也只打印一行 skipped。
- 可选参数：`--home <DSH_HOME>`（默认环境变量 `DSH_HOME` 或 `%USERPROFILE%\.dsh`）、`--profile <名字>`（默认 `desktop`）。

## 已知限制

- 仅 Windows（依赖 PowerShell 与计划任务）。
- **兜底不是盲杀**：`agent/turn-stopping` 没来时，20 秒后先核对武装会话自己的日志里「本回合的最终输出是否已落盘」（`turn/end` 或收尾 assistant 消息），确认落盘才动手；没落盘就每 5 秒再看，最多 10 分钟，等不到只撤武装、不杀进程。日志不可读（拿不到会话 id / 运行时没有 zstd）时退回只认钩子——这种情况下万一宿主不发事件，重启就不会发生，手动重启即可。
- **跨会话保活依赖宿主的 `agents` 服务**：拿不到时退回只认本会话回合结束，此时别的会话若正在跑回合，仍可能被掐断。
- 如果 DSH 在 5 秒内不肯优雅退出，会被强杀；Electron 被强杀时可能弹出错误对话框（这是 Electron 的行为，不是本插件能控制的）。
- 默认的可执行文件路径是 `D:\deepseek H\DeepSeek Harness.exe`，装在别处改配置文件里的 `exePath`（0.3.11 起），不必再动脚本。

## 版本要点

- **1.2.3**：9.1 + 9.2。① 判定无需接续时不再写「（本次重启：判定无需接续…）」占位记录——`pending` 留空就什么记录都不写，重启后不会回填、更不会自动执行（并清掉本会话遗留的旧热备）；② 工作票第 4 项 `autoExecute`（可选）：由调用方会话自己决定，`false` = 本次只回填、不自动发送；不填 / `true` = 跟随设置页「自动发送」。写进接续记录 `autoExecute` 字段，快照带 `pendingAutoExecute`，客户端 `run()` 只有在 `autoSubmit === 'on'` 且 `pendingAutoExecute !== false` 时才排自动发送，否则记 `DSHRESTART_SUBMIT_SKIP 工作票本次不自动执行`；`pending_read`/`describe` 会注明「不自动执行」。老记录缺该字段按 `true`（跟随设置页）。③ 仓库新增可选下载 `extras/engram-consolidation-check.mjs`（不在安装包、不同步到脚本版）：只读检查 dsh-engram 的 `user.db` 整理定时器在下次重启后会不会真跑（只对 engram 的 user.db 整理这一部分有效）。
- **1.2.2**：没装 `dsh-bili-light` 时自动发送不再等红绿灯。`GET /dsh-restart/light` 在 state 文件不存在时返回 `exists=false`：客户端 `waitLightThenSubmit` 见到 `exists=false` 就跳过等待、直接按回车发送（标记 `DSHRESTART_LIGHT_SKIP`）；装了但未就绪（`exists=true` 且 `ready=false`）仍每 1.5 秒等一次，不绕过。

- **1.2.1**：接续记录只回填到「发起重启的那个会话」。`GET /dsh-restart/pending` 新增 `pendingSessionId`（记录归属的会话 id）；客户端启动时先看当前窗口打开的会话（`localStorage` 的 `dsh.sessions.current.sessionId`），不一样就用 `uiWorkspace.openSession(...)` 切回发起重启的会话再回填；切不过去就跳过（标记 `DSHRESTART_RESTORE_SKIP wrong-session …`）且不消费记录、4 秒后重试（最多 8 次），**绝不把接续文本填进别的会话，更不在别的会话里自动发送**。消费记录时带上记录 id（`{consume:true, id}`），只清这一条；自动发送前与等待红绿灯期间也会核对当前会话，用户切走会话就放弃本次自动发送。
- **1.2.0**：接续自动发送前先看红绿灯（依赖 dsh-bili-light，不做不看红绿灯的通用版）。重启后把接续文本回填进输入框，原先固定 1.2 秒后自动发送；长会话刚重启时上下文还在加载 / 压缩代理未就绪，发送会 400（CONTEXT_WINDOW_EXCEEDED）。现在改成轮询宿主新增的只读接口 `GET /dsh-restart/light`（宿主读 `$DSH_HOME\bili-light\state.json`，判定 `light === "green" && checking === false && (now - updatedAt) < 20000`；超过 20 秒没更新按未就绪算），判定可以发才按回车/点发送；没绿就每 1.5 秒再看，一直等、不绕过。等待原因写进 localStorage 标记（`DSHRESTART_SUBMIT_WAIT`），并在变化或每 15 秒报到插件日志（「接续等待红绿灯：…」）；等绿期间输入框若被用户清空或已发出，就放弃本次自动发送。既有的防循环 / 余额 / 预算 / 谷时检查仍在发送那一刻执行。
- **1.1.5**：把前摇那一下的可见窗口也藏起来。1.1.4 只改了后摇：开火时仍用 detached 的 `cmd.exe /c powershell.exe -WindowStyle Hidden` 去跑 `restart.ps1`，而 Windows 11 默认终端是 Windows Terminal 时，`windowsHide` 挡不住它弹一个「处理框」（实测 spawn 后约 1.5 秒出现一个 WindowsTerminal 窗口）。现在改成用 `scripts/restart-hidden.vbs` 经 `wscript.exe` 隐藏启动 `restart.ps1`（参数逐个传给 vbs，中文、空格、引号都不丢）；同时给 `git credential fill` 的 spawnSync 和脚本版读配置的 spawn 补了 `windowsHide` / `-WindowStyle Hidden`。90 秒接续核对只是进程内的 `setTimeout` + 日志，不启任何进程。
- **1.1.4**：重新把重启过程中的控制台窗口藏起来。后摇拉起 DSH 的计划任务原来直接跑 `powershell.exe`（0.3.7 起按当时要求改成可见），每次重启都会弹一个处理框；现在改成用 `scripts/relaunch-hidden.vbs` 经 `wscript.exe`（GUI 子系统，不带控制台）隐藏启动 `relaunch.ps1`，`relaunch.ps1` 再用 `explorer.exe` 拉开 DSH；老版本同步的目录里若还没有 vbs，自动退回带 `-WindowStyle Hidden` 的写法。开火前体检里的子进程查询（`listHostChildren`）也补了 `-WindowStyle Hidden`。
- **1.1.3**：「检查更新」按钮从只查升级为能真的发起更新。点一下 → 读 GitHub 最新 release → 有新版就直接下载并替换插件文件（`lib/update.mjs`：下载三路线兜底 release 附件 / codeload zipball / api zipball，解压两路线兜底 `tar.exe` / PowerShell `Expand-Archive`，校验 package.json 的包名、版本和必需文件后逐文件覆盖，先备份、拷贝出错回滚）；成功提示「更新成功：已从 vX 更新到 vY，重启 DSH 后生效」，失败提示失败原因 + 当前仍是哪个版本 + 手动下载地址（`https://github.com/artknghts/dsh-restart/releases`）。新增 `POST /dsh-restart/do-update` 接口（同源、只接受 POST、同一时刻只允许一个更新）；检查更新失败也带手动下载地址。
- **1.1.2**：1.1.1 验收：阶段计时数字已经出来（前摇 11.9s / 退出 5.5s / 后摇 20.7s / 拉起 0.8s / 触发到界面 51.2s），但开火前体检里草稿一行仍是「草稿状态未知（客户端没有上报）」。查下来是渲染进程的定时器被节流（实验：一次 `setTimeout(consume, 3000)` 实际 4 分多钟后才到；窗口不在前台时 Chromium 会把定时器约到每分钟一次），10 秒的「新鲜线」太短。修：① 新鲜线放宽到 2 分钟；② 输入框 `input` 事件（敲字/粘贴/清空）立刻上报一次，不靠定时器；③ 服务端给草稿心跳留痕（状态翻转立刻记、平时每分钟最多一行），以后日志能直接分辨「上报了」和「没上报」。
- **1.1.1**：1.1.0 验收后补两处：① 阶段计时汇总里前摇/退出/后摇/拉起/窗口全是「—」——PowerShell 侧写的是 ISO 字符串，node 侧只认毫秒数；现在两种格式都认（`stageMs`）。② 草稿心跳只在内容变化时才发 POST：启动那一下若撞上 `/dsh-restart/draft` 还没注册就再也不报，草稿放超过 10 秒也会被当成「没上报」；现在没变化也每 3 秒续一次。
- **1.1.0**：工作票跨会话保活 + 细化。① 签票会话回合结束后，若还有别的会话在跑回合（`agents` 服务里 `status !== idle`），等它们全部空闲再关进程；② 开火前体检：未完成的工具调用 / 输入框未发送草稿 / 签票后新冒出的子进程，命中就暂缓并写日志；③ 阶段计时：每次重启写 `last-cycle.json`，日志打一行各阶段耗时汇总；④ 失败分支：拉起后 60 秒无进程或 60 秒无窗口各补拉一次、仍失败写 `last-failure.txt`；重启后 90 秒接续仍未被领走记一条 failure（内容不丢）。
- **1.0.2**：设置页**自动保存**——改了任何一项（勾选框、下拉、输入框）约 0.6 秒后自动写入配置文件，面板底部会显示「已自动保存到 …」；「保存」按钮保留（立即保存）；「读取」脚本设置后也会自动保存；「恢复默认」会先取消排队的自动保存再重置。
- **0.10.11**：修「中文用户打开面板却是英文」——0.10.10 的 auto 先读 `<html lang>`，而 DSH 的 html lang 不一定是界面语言，于是被判成英文；现在改成先看系统/浏览器语言（带 `zh` 就按中文），再退回 `<html lang>`。设置里被误写成 `en` 的 `uiLang` 已改回 `auto`。

- **0.10.10**：面板第十轮（收尾，不再加功能）。① 左侧标签列收窄到 128px、按钮内边距缩小、说明列改成吃满剩余宽度，「脚本版」那三行说明在中文下不再多折一次；② **点星状态能读到了**：以前只认环境变量里的 `GITHUB_TOKEN`，现在按「环境变量 → gh CLI 的 hosts.yml → 系统 git 凭据管理器（`git credential fill`）」的顺序找令牌；细粒度 PAT 没有 Starring 权限（403）时退回公开的 `stargazers` 列表判断，星是公开的，不需要额外授权；③ 设置面板支持**中英双语**，`uiLang` = `auto`（默认，跟随 DSH 界面语言，读 `<html lang>`，没有就看浏览器语言）/ `zh` / `en`，面板底部有切换项。
- **0.10.9**：面板第九轮（收尾）。①「接续存放路径」和「脚本版」的说明各自拆成多行；②「★ 去 GitHub 点星」改成会看状态：宿主能读到 GitHub 凭据且已点星显示黄色实心 ★，没点或读不到凭据显示空心 ☆；③「仅谷时自动发送」默认勾选。
- **0.10.8**：面板第八轮。①「重新估计」只在面板里显示一次结果，底部不再重复打「重新估计完成」；②「更新」改名「覆盖」，说明改为「用当前设置覆盖所选脚本的内容」；③「重新读取」改名「读取」，并挪到「脚本版」一行，和「生成」「覆盖」并排（它的效果是反向覆盖：读脚本设置、应用到面板）；④README 补了脚本版的三点须知——脚本版用于对话加载不了工具时、覆盖是为了保留文件名、工作票暂不支持多对话同时重启。
- **0.10.7**：面板第七轮。①「重新估计」按钮横排（不再竖着折行）；②「单轮 token 开销预估」不再显示模型名，只显示口径和 token；③接续记录里的限额改成**按每一轮实际用的模型**分别取价（DeepSeek 走官方价、其它模型走你填的价），整段累加，窗口到「下一次非回填输入或冷备过期」为止；④设置里的「DeepSeek / 非 DeepSeek」二选一不是全局价目开关——DeepSeek 模型无论如何都走官方表，手填的六个数只给非 DeepSeek 模型用；⑤「接续存放路径」换到别处时会自动建出 `hot\`、`cold\` 两个目录；⑥「脚本版」拆成「生成」「更新」两个按钮：生成=把插件自带脚本整批写到 `restart-dsh\scripts\`，更新=先列出那里已有的脚本，点哪个就用当前版本重写哪个。
- **0.10.6**：面板第六轮。①删掉「每次自动发送预估」整行——元的部分改成写进接续记录，跟本会话的限额直接比较；②「单轮 token 开销预估」只显示 token，不折钱；③单价二选一按钮加选中高亮；④「用量估算口径」收成「用量估算取 N 轮」，安全系数去掉（和限额功能重复）；⑤删掉「按官方价表…是估算不是账单」「安全系数只用于…」两条备注；⑥每 10 轮自动重算只在勾选「自动发送」时计数。另：重启后前端偶尔丢掉最后一条回复气泡，正文其实已落盘，属显示问题。
- **0.10.5**：预估提醒改成逐行显示：保留「每次约 X 元（口径 × 系数）」「限额 ¥N 还够 K 次」「余额 ¥M 还够 J 次」，删掉「先到的是限额/余额」，新增两行「自动发送限额触发时，能自动发送 K 次」「余额还够自动发送 J 次」——只提醒，不拦截。
- **0.10.4**：面板第五轮。①「用量估算取 N 轮」改成口径可选：取最近 N 轮 / 全部平均 / 上一轮（默认取最近 5 轮），旁边加安全系数 1.5 / 2（默认 1.5）；②「自动发送限额」下面新增「每次自动发送预估」——按所选口径 × 安全系数算出每次约多少钱，再算限额和余额各还够几次、哪个先到，**只提醒不拦截**；③ 低余额停止与限额保持在自动发送这一段里，未勾「自动发送」时一起置灰。


- **0.10.3**：面板第四轮。①「低余额停止阈值」改名「低余额停止自动发送」，备注只留「余额未知时不参与判断」；②「自动发送限额」备注改成「每次非回填输入后重置」；③「实测用量」独立行删掉，换成「单轮 token 开销预估」（token × 当前选的单价）；④ 单价二选一放到「自动发送限额」下面，默认 DeepSeek（自动取官方价），选「非 DeepSeek」才展开六个峰谷价框；⑤「用量估算取 N 轮」+「重新估计」按钮：按钮按时间把**跨会话**的接续记录抓出来逐条重算并显示过程，每 10 轮输出也会自动重算一次；⑥ 每次重启会把本轮 token 用量写进接续记录（老记录没有，会标「跳过」）。
- **0.10.2**：设置页第三轮。① 五个档位按钮现在同时改「每小时」和「同内容」两个数（之前连调三次 patch 互相覆盖，只改到后一个）；②「每小时最多发送」「发送同内容至少间隔」补上单位「次 / 小时」，`0 = 不限制` 挪进输入框占位；③ 所有数字输入改成纯文本框，不再带上下箭头；④ 没勾「自动发送」时，从「仅谷时自动发送」到低余额停止这一段的控件全变灰不可改；⑤「低余额停止阈值」挪到「自动发送限额」上面；⑥ 中午 / 夜间谷时收进「仅谷时自动发送」的二级菜单，勾了才出现。
- **0.10.1**：按用户第二条备注重排。① 冷备唤醒的说明改成「输入后读取当前会话未删冷备；多个用逗号隔开」，没读到冷备时把原因写回输入框（`DSHRESTART_COLD_WAKE`），不再让模型自己去翻文件；② 二级菜单加「低价时段」开关，开了才出现起止时间和谷时三个单价；③「总开销上限」改名「自动发送限额」，`0 = 不限` 写进输入框占位；④ 回填强度备注改成「热备接续文件」；⑤ 防循环从三档下拉改成「每小时最多 / 同内容至少间隔」两个输入框 + 5 个按钮（宽松 12 次/6 小时、标准 6 次/12 小时、严格 3 次/24 小时、不限制、自定义），三档说明文字删掉。
- **0.10.0**：设置页按用户口径重排。① 去掉「每轮估算」和旧的三单价；② 新增**冷备唤醒词**：在输入框里打「读取接续文件」（可改），插件去读**本会话**还没删除的冷备并写进框里；③ 单价改成**按模型 + 峰谷**：内置 `deepseek-flash` / `deepseek-v4-pro` 的官方价（元/百万 token），模型不在内置表里就去 `api-docs.deepseek.com` 的 `.md` 价格页抓一次（缓存 6 小时），还认不出才按 0.5 元/轮兜底；④ 三个单价扩成**六个**（峰时三个 + 谷时三个），放进二级菜单，只有勾「非 DeepSeek 模型」才出现；⑤ **总开销上限按会话绑定**：从用户最后一次亲手输入开始累计，插件回填的内容不算用户输入，所以循环跑再久也只在同一个窗口里累加。冷备备注改成「不主动读接续，每日首次运行删除超时接续」。
- **0.9.9**：防循环从写死的「30 分钟 2 次 + 12 小时同内容」改成三档：`loopGuardLevel` = `loose` 宽松（60 分钟最多 4 次、同内容 6 小时）/ `standard` 标准（30 分钟 2 次、12 小时）/ `strict` 严格（15 分钟 1 次、24 小时），面板上直接选。拦截时会说清是哪一档、哪个窗口、几次。脚本版只负责重启和读写接续，自动发送的节流在面板/浏览器那侧，所以脚本版没有对应旋钮。
- **0.9.8**：每轮花费不再拍脑袋——新增 `lib/usage.mjs` 从会话日志（`$DSH_HOME/sessions/**/session.v4.jsonl.zstd`）里读最近 N 轮的真实 token 用量（`inputTokens` / `cacheReadTokens` / `outputTokens`），按你填的单价折成元，`budgetYuan` 的累计改用它；取不到日志或单价填 0 时退回 `costPerRoundYuan`。新增只读接口 `GET /dsh-restart/usage`（结果缓存 30 秒）。顺手修掉一个一直没生效的闸门：`loopGuard(text)` 没拿到 `state`，里面的「仅谷时」「低余额」「总开销」三段全部抛 ReferenceError 被静默吞掉——现在传了 `state`；预算累计的「次数」也从 `log.length`（函数的参数个数，恒为小常数）改成真实的自动提交次数。
- **0.9.7**：「重新读取」改成读**脚本版**的设置——面板不再只把 `config.json` 重读一遍，而是跑脚本自己的 `Get-DshRestartConfig`（`scripts\dsh-restart-read-config.ps1`），拿到脚本实际会用的值（含默认值补齐和老字段迁移），只更新前摇/后摇/体面等待/热备时长/冷备保留/接续路径这几项；回填强度、自动发送、额度这些插件专用项不动。读不到脚本（没生成、PowerShell 失败）时给出原因，不会把面板清空。新增只读接口 `GET /dsh-restart/script-config`。
- **0.9.6**：热备时长的单位从「小时」改成「分钟」，默认 30，面板直接显示 30 而不是 0.5。`config.json` 里的字段改名 `pendingTtlMinutes`；读到 0.9.0–0.9.5 的 `pendingTtlHours` 会自动乘 60 迁过来，0.8 时代的 `pendingTtlHours: 6`（没有 `coldKeepDays`）仍按旧语义迁成 30 分钟。脚本版的 `dsh-restart-config.ps1` / `dsh-restart-pending.ps1` 同步改成分钟。
- **0.9.5**：脚本版补齐到和插件版同一套语义。新增 `scripts\dsh-restart-pending.ps1`（PowerShell 写的热备/冷备、按会话/工作区分文件、AGENTS.md 标记块），`restart-dsh.ps1` 支持 `-List / -Read / -Read -Cold / -Clear / -Clear -All / -Clear -ColdOnly / -WriteOnly`，和插件版共用 `config.json` 与 `pending\`。插件启动时把自带脚本同步到 `$DSH_HOME\restart-dsh\scripts\`，设置页加了「生成/更新脚本版」按钮。顺带修了 `dsh-restart-config.ps1` 两个老问题：`pendingTtlHours` 用 `[int]` 读会把 0.5 变 0、默认值还是 6。所有 `.ps1` 统一 UTF-8 带 BOM——没 BOM 时 PowerShell 5.1 把中文读成乱码，测试脚本当场语法错误。
- **0.9.4**：修「热备时长」显示 6 小时——两个原因。① 0.9.0 换成热备/冷备后默认值改成 0.5 小时，但老 `config.json` 里还存着 0.8 时代的 `pendingTtlHours: 6`，读配置时旧值盖过了新默认；现在读到「没有 `coldKeepDays` 字段的配置」就当成老配置，自动把 6 迁成 0.5。② 读配置/存配置对 `pendingTtlHours` 用了 `Math.floor`，0.5 会被抹成 0——热备刚写就过期。现在这个字段按两位小数保留，面板输入框也允许 0.1 步进，说明里写了「0.5 = 30 分钟」。
- **0.9.3**：兜底保留，但改成「先核对输出」——20 秒后读会话日志（`$DSH_HOME\sessions\<工作区>\<会话>\session*.jsonl.zstd`，按 zstd 帧扫尾部 512KB），只有看到 `time > 武装时刻` 的 `turn/end` 或「只有 text、没有 tool-call」的收尾 assistant 消息，才认为 `outputDone` 成立并动手；没落盘每 5 秒再看，10 分钟等不到只撤武装。工作票的 `outputDone` 从此有机器证据，不再只靠自觉。
- **0.9.2**：删掉「20 秒定时兜底」——它从调用工具那一刻起算，长回合会在回复还没生成完时把进程掐掉（2026-12-05 21:31 真发生了，日志里是「20 秒定时兜底（钩子没到）」）。现在只认 `agent/turn-stopping`；钩子 5 分钟不来就撤武装、只写日志，不关进程。另修工作区取错：之前只读 `header.meta.cwd`，拿到的是 `D:\.dsh\profiles\desktop`（启动目录），接续记录被写进 profile 的 `AGENTS.md`，工作区里看不见；现在按 `session.cwd → header.cwd → header.meta.cwd → exec.cwd` 依次取，并拒绝 profiles 目录，取到哪个字段会写进日志。
- **0.9.1**：设置页加「版本 + 检查更新」——读 GitHub 的 `releases/latest` 和本机版本比，有新版给下载地址，本机比发布版新也直说；只查不下载。新增只读接口 `GET /dsh-restart/check-update`，`/dsh-restart/config` 的 GET 回包带上 `version`（面板不再靠写死的版本号）。
- **0.9.0**：接续记录拆热备/冷备——热备默认 30 分钟（没超时无论回填档都读），超时自动转冷备、默认留 7 天、每天首次运行清过期；冷备只有用户明确说「读取接续文件」时才读（`pending_read({cold:true})`）。文件按会话分（`pending\hot\<会话>.json` / `pending\cold\`），旧的单文件自动迁移；同一工作区的多条记录合并进一个 `AGENTS.md` 标记块。
- **0.8.8**：回退 0.8.6 的 `output.schema` A/B——把三个工具的 output schema 硬编码成 `object` 会让每次调用都报 `invalid output: "value" must be an object`（`define-tool.js` 现在按调用方声明的 schema 编译）。顺带查清：**output schema 不影响模型侧工具可见性**，宿主只向模型投影 `name / description / parameters / deferLoading`。
- **0.6.1**：「默认值回填」改名「固定文本回填」，注释不再有歧义；谷时口径改成与 `dsh-bili-scroll` 一致（工作日 09-12、14-18 为峰，其余与周末为谷）；设置页新增「打开接续文件夹」按钮；「重读」改叫「重新读取」并加说明。
- **0.8.0**：目录收敛到 `$DSH_HOME\restart-dsh\`（`config.json` + `pending\` + `scripts\`，旧的 `$DSH_HOME\dsh-restart.config.json` 首次读取时自动迁移）；余额改为启动时与每 10 分钟自动读取（面板不再手填），低于阈值就不自动发送；设置面板底部只留一个「文件目录」按钮。
- **0.7.0**：谷时拆成「中午谷时」和「夜间谷时」两个开关（与 `dsh-bili-scroll` 一致）；面板上余额可以直接点「读取」从 DeepSeek 官方接口取（API key 优先、账号服务兜底），读不到还可以手填；面板底部那行路径改成按钮，一点就打开配置文件所在目录；`restoreDraft` 的注释按你的要求只留一句「不回填也会读取未超时的接续文件」。
- **0.6.0**：默认档位更顺手（`restoreDraft` 默认 `light`）；「接续文件回填强度」四档（不回填 / 默认值回填 / 轻量回填 / 全量回填）；新增「默认回填文字」「仅谷时自动发送」「当前余额 + 低余额停止」「恢复默认设置」按钮；`POST /dsh-restart/config` 支持 `{ "reset": true }`。
- **0.5.0**：设置页多出「自动重启」一节（前摇/后摇/体面等待/接续过期/回填强度/自动发送/总开销上限/每轮估算/接续路径/点星），配置读写接口 `GET`·`POST /dsh-restart/config`。
- **0.4.1**：回填之后可以自动敲回车（`autoSubmit`，默认关），带防循环闸：30 分钟内最多自动发 2 次、12 小时内同样内容不重发。
- **0.4.0**：客户端半真正干活了——重启后把接续写回输入框（`restoreDraft` = off / light / full），写完自动清记录；node 半开了同源只读接口 `GET /dsh-restart/pending`，跨站 origin 一律 403。
- **0.3.13**：客户端半探针实跑通过（重启后 20 秒在 leveldb 里留下 `DSHRESTART_PROBE_OK`），证明插件能被界面侧加载。
- **0.3.12**：加入 「客户端半」探针（lib/client.js，dsh.client = { platform: 'web' }）。它只在渲染进程控制台打一行 [dsh-restart][client] 客户端半已加载，用来验证插件能被界面侧加载——这是 0.4.0「重启后把接续写回输入框」的地基。
- **v0.3.0**：重启改在回合结束时触发（先武装，`turn-stopping` 后执行），回复不会被掐断；加工作票三项确认。
- **v0.3.5**：`restart.ps1` 先等前摇再关进程（早期版本一进门就杀）。
- **v0.3.7**：前后摇定为 10 秒 / 20 秒；拉起时不隐藏窗口，用户能看到新的处理框。
- **v0.3.8**：注册表回读诊断，确认三个工具确实进了工具表。
- **v0.3.9**：修两个致命 bug——detached 启动改成 cmd.exe 代启（PowerShell 5.1 在 DETACHED_PROCESS 下秒退）；工具回执按宿主约定 (args, value) 渲染，不再返回空白。
- **v0.3.10**：`restart.ps1` 加 `-FromTicket`，手工跑脚本时日志里打一行提醒（不拒绝执行）。

- **v0.3.11**：新增 `dsh-restart.config.json`——前后摇、体面等待、接续过期时长、拉起的 exe 路径都能改（工具版与脚本版共用）；新增脚本版入口 `scripts\restart-dsh.ps1` / `.cmd`。

- **0.5.0**：设置页多了「自动重启」一节（前后摇、回填强度、自动发送、总开销上限、接续路径、点星）；自动发送新增总开销闸（估算制）。

## 许可

MITNC-1.0（MIT + NO CLAUDE）：给所有人 MIT 式权限，唯独把 Anthropic, PBC 排除在外；属 source-available（非 OSI 开源）。全文见 [LICENSE](LICENSE)，模板来自 [the-shop/mitnc](https://github.com/the-shop/mitnc)。

### 1.0.2

- 设置页改任何一项都自动保存（防抖 600 毫秒），不再需要手动点「保存」。

### 1.0.1

- 对外展示名改为 **dsh-restart-relay**（仓库与安装名仍是 `dsh-restart`，不影响已装用户）。
- README 删掉「这个功能确实没人做」的旧说法：同类同名插件已有若干（网页端按钮、桌面端确认框、启动回滚守护），本插件的差异点改在开头写清——计划任务重启、文件式接续、脚本版兜底。

### 1.0.0

- `1.0.0` 是第一个稳定版；之前 0.9.x / 0.10.x 的所有面板与脚本版能力都在。
- 设置页「档位」改名为「防循环挡位」，默认档位从「宽松」（12 次 / 6 小时）改为「标准」（6 次 / 12 小时）。
- 工作计划新增「工作票跨会话保活可能性研究」：目前工作票只在发起重启的那个会话里生效，多会话并行时 A 会话发出的重启可能掐断 B 会话的回复，后续研究保活方案。

### 0.10.13

- 「打开接续文件夹」现在打开的是**实际配置的接续目录**（自定义接续存放路径后也指对地方），不再固定指向 `restart-dsh\` 根目录；目录不存在时会先建好 hot/cold。
- README 开头补了一行英文翻译。

### 0.10.12

- **兜底核对不再死盯一个会话日志**：武装时记下的会话文件如果已经停止写入（常见于前端另开了会话），
  兜底会改用「最近在写的会话日志」核对最终输出是否落盘，再决定动不动手；仍不会盲杀。
- 其余无变化。
