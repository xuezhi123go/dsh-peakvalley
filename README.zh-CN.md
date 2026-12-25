# dsh-peakvalley — DeepSeek Harness 峰谷时段调度插件

[English](./README.md) | 简体中文

在 DeepSeek 官方**峰时**，自动暂停 DeepSeek 模型会话的**新回合**（不发出模型请求、不消耗 token）；正在进行中的回合照常跑完、不打断工具调用；一旦进入**谷时**（空闲价时段），被挂起的消息自动继续处理，无需任何确认。

每个会话都有独立的开关（默认开启，重启后保留）：进入会话后，输入区工具行左侧会常驻一个紧凑的两字状态快捷开关（「暂停 / 等待 / 继续 / 直通」等），点一下立即生效；打开会话面板的「峰谷调度」卡片也能切换，两处状态实时一致。也可以用斜杠命令 `/peakvalley`。

> 社区插件，非 DeepSeek 官方出品。时段口径以 [DeepSeek 官方 API 定价页](https://api-docs.deepseek.com/zh-cn/quick_start/pricing) 为准，如官方调整，可用配置覆盖。

## 功能一览

- **峰时只拦“新回合”**：在 `agent/pre-step`（step 1）处挂起，挂起发生在任何模型请求之前；`step > 1` 一律放行。
- **在跑的回合不打断**：峰时开始时正在运行的会话（及其子 agent）记入宽限名单，直到该回合自然结束；后台任务进程不会被杀。
- **谷时自动继续**：边界定时器（分段最长 10 分钟重算）+ 30 秒兜底心跳 + 每次 pre-step 即时判定；休眠唤醒、时钟跳变和进程重启后都会按当前时刻重新判定并自动放行（重启补偿见“行为细节 → 自动恢复”）。
- **只影响 DeepSeek 模型会话**：按 `provider` 或 `model` 的不区分大小写子串判定（默认 `deepseek`），官方通道和第三方网关上的 DeepSeek 模型都覆盖，其他模型完全不受影响。
- **会话级开关**：默认开启，按会话分别持久化到 `$DSH_HOME/storages/peakvalley/state.json`。
- **输入区快捷开关**：进入会话即可在输入区工具行（`conversation.input.left` slot）看到并切换本会话开关，无需打开会话面板；与面板卡片共享同一份状态和轮询。快捷开关只显示一个两字状态词：峰时已启用显示黄色「暂停」，有回合挂起时显示橙色「等待」（悬停/无障碍标签显示等待数量和自动恢复时间），谷时已启用显示绿色「继续」，本会话关闭自动暂停显示灰色「直通」，非 DeepSeek 会话显示「豁免」并禁用，插件总开关关闭显示「停用」，读取中显示「读取」；切换失败会回滚并显示红色「失败」，可再点一次重试，状态读取/轮询失败显示红色「重试」。
- **会话内提示**：挂起/恢复时在对话里插入一条简短提示（显示为“上下文注入 peakvalley …”）。
- **时间表、文案全可配**：时区、星期、峰时窗口、节假日（内置 2026/2027 法定节假日表，可追加）、“是否算 DeepSeek 模型”的匹配串、提示文案。

## 默认峰谷时段

DeepSeek 官方 API 价格页（北京时间）：

| 时段 | 范围 | 价格 |
| --- | --- | --- |
| 峰时 | 周一至周五（不含中国法定节假日）09:00–12:00、14:00–18:00 | 标准价 |
| 谷时 | 其余所有时间，含周末及法定节假日全天 | 峰价一半（空闲价） |

插件内置 2026、2027 年国务院公布的法定节假日日期（见 `lib/holidays.js`），节假日全天按谷时处理。官方文案对周末写的是“含周末”，因此调休上班的周末仍按谷时处理（不建模调休补班日）。2028 年及以后可在配置里用 `holidayDates` 追加，或关闭 `builtinHolidays` 只用自己的表。

## 安装

需要 DeepSeek Harness Desktop（不声明 `engines.dsh` 版本范围，已在 0.3.0-rc.3 / rc.4 / 0.4.0-alpha.1 上验证）、Node.js 20+。

### DeepSeek Harness Desktop（推荐）

打开 DeepSeek Harness Desktop → **Plugins（插件）→ Add plugin**，填入下方 Release 包地址（也可以直接填 npm 包名 `dsh-peakvalley`），或选择已下载到本地的 `dsh-peakvalley-0.2.0.tgz`，按界面提示完成安装并按需重启 DSH。桌面端自己管理保留的 `desktop` profile，通过插件管理器安装能确保装进正在使用的 profile 并由应用触发重载。

```text
https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz
```

### 命令行（`dsh web` / CLI / 其他 profile）

如果使用 `dsh web`、CLI 或自建 profile，可以用 DSH 自带的插件命令（注意命令使用的 `DSH_HOME` 和 `--profile` 要与目标 profile 一致）：

```bash
# npm（已发布到 npm）
dsh plugin --profile desktop add dsh-peakvalley

# GitHub Release 里的预构建包
dsh plugin --profile desktop add https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz

# 或直接从发布页下载 dsh-peakvalley-0.2.0.tgz 后本地安装
dsh plugin --profile desktop add ./dsh-peakvalley-0.2.0.tgz
```

`dsh plugin add` 会把插件写入 profile 的 `dependencies`，并因为包内声明了 `dsh.bundle.patch` 自动加入 `dsh.profile.bundles`；插件自带的 `cordis.patch.yml` 会把插件行插入配置树，无需手工编辑 `cordis.patch.yml`。装完后重新启动对应的 DSH 实例即可生效。

<details>
<summary>手工安装（等价的 profile 配置）</summary>

编辑 `~/.dsh/profiles/desktop/package.json`：

```json
{
  "dependencies": {
    "dsh-peakvalley": "https://github.com/xuezhi123go/dsh-peakvalley/releases/download/v0.2.0/dsh-peakvalley-0.2.0.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "…原有项…",
        "dsh-peakvalley"
      ]
    }
  }
}
```

然后在 profile 目录执行 `pnpm install`（或再跑一次 `dsh plugin --profile desktop add …` 让 DSH 代为安装）。

</details>

## 使用

### 输入区快捷开关

进入任意会话，输入框左下方工具行（加号、权限、Plan 控件之后）常驻一个紧凑的快捷开关（DSH slot `conversation.input.left`，`role=switch`），只显示一个两字状态词，不需要先打开会话面板：

- 峰时且本会话已开启：黄色圆点和文字「暂停」；悬停可看当前阶段和开关说明；
- 峰时本会话有新回合被挂起时：快捷开关变为「等待」（橙色边框和文字），不会让对话看起来像无故卡死；悬停提示和无障碍标签会显示等待中的回合数及自动恢复时间；点击会关闭本会话开关并立即放行已挂起回合（面板卡片同步更新）；
- 谷时且本会话已开启：绿色圆点和文字「继续」，消息照常发送；
- 本会话关闭自动暂停：灰色圆点和文字「直通」，点击可重新开启；
- 点击立即切换本会话开关，与「会话面板 → 峰谷调度」卡片共用同一份会话状态和 `/peakvalley/state`、`/peakvalley/toggle` 接口，两处同步刷新（每会话只保留一个 4 秒轮询）；
- 非 DeepSeek 模型会话显示「豁免」并禁用；插件总开关关闭时显示「停用」；状态读取失败时（包括首次加载失败，或已有旧状态时轮询失败）显示红色「重试」，点击重新读取状态，成功后恢复对应状态词；详细原因放在悬停提示和无障碍标签（`title` / `aria-label`）中；
- 点击切换时如果 `/peakvalley/toggle` 失败（HTTP 非 2xx 或网络错误），乐观切换会回滚，快捷开关显示红色「失败」并在 `title` / `aria-label` 中给出原因；按钮仍可点击，再点一次重试，之后任一次成功（点击重试或 4 秒轮询成功）都会清除错误文案与错误样式。

### 会话面板卡片

「会话面板 → 峰谷调度」作为详细视图保留，与输入区快捷开关显示同一份状态：

打开任意会话 → 顶部 **会话面板** → **峰谷调度**：

- 当前阶段：`峰时` / `谷时`，以及当前窗口或下次切换时间（如“17:00–18:30 · 18:30 后进入谷时”“下次峰时 12-18 09:00”）；
- 本会话已挂起的新回合数（峰时才会出现）；
- **峰时自动暂停** 开关（`role=switch`）：关掉会立刻放行本会话已挂起的回合，并写入提示；
- 当前会话使用的模型是否为 DeepSeek（“当前会话使用 DeepSeek 模型” / “当前模型不是 DeepSeek，不受影响”）。

### 斜杠命令

```
/peakvalley            查看当前会话状态
/peakvalley status     同上
/peakvalley off        关闭本会话的峰时暂停（立即放行已挂起回合）
/peakvalley on         重新开启本会话的峰时暂停
```

### 行为细节

- **挂起的是什么**：峰时里你发出的新消息、后台任务完成通知唤醒的新回合、定时提醒触发的新回合，只要属于 DeepSeek 模型会话，都会在发出模型请求前停住；回合处于“处理中”，不消耗 token。
- **正在跑的回合**：进入峰时瞬间正在运行的根会话记入宽限名单（grace），它的后续步骤（`step > 1`）以及它派生的子 agent 的第一回合都放行，直到该根会话 `turn/end` 或变为 idle；之后的新回合照常挂起。运行中回合里通过 **steer** 按钮追加的消息属于该回合的后续步骤（`step > 1`），会随当前回合在峰时照常处理，不会被暂停（暂停 steer 等于在 step 边界冻结正在跑的回合）；普通发送/排队消息仍按新回合在峰时挂起。
- **后台任务 / 定时任务 / 子 agent**：插件**不暂停、不终止**本地后台进程或定时器本身，它们继续运行且不消耗模型 token（任务自己直接调用外部模型 API 的除外）；只在峰时挂起它们触发的 DeepSeek 新回合，谷时自动继续。子 agent 在峰时被挂起后，会在谷时或关闭根会话开关时随根会话一起自动恢复。
- **自动恢复**：到谷时边界后，所有挂起回合按原顺序继续，无需用户确认；休眠唤醒（进程未退出）按当前时刻重新判定并自动放行。**进程重启**（被杀死或退出）：DSH 默认 profile 重启后不会自己唤醒恢复出来的 pending inbox（`wakeDriver()` 只在 `send()` 时调用），所以插件在挂起时把会话 id 写入状态文件的 `parked` 列表；重启后启动时通过 `sessionController.resolveAgent` 恢复这些会话（精简 profile 没有该服务时回退到 `agents.resume`），再按当前时刻处理：谷时立即用一条恢复提示 `steer` 唤醒（恢复提示和原排队消息进入同一 step，只发一次模型请求），峰时只登记等待、到谷时边界再唤醒；通过界面或其他方式恢复的会话由 `agent/created` 监听兜底。只处理 DeepSeek 模型会话；普通会话开关关闭时不会主动唤醒，除非它带着插件写入的 `parked` 标记。
- **提示消息**：挂起/恢复都会插入一条 `user/message`（`source.kind = "peakvalley"`、`form = "notice"`），在对话里显示为“上下文注入 peakvalley”。DSH 的会话日志要求首个 surface 节点必须是 `system/message`，所以**全新会话的第一次提问就被挂起**时，这两条提示（暂停 → 恢复）会随恢复后的回合一起写入日志，顺序仍为：暂停提示、恢复提示、你的消息、回复；已经进入过回合的会话则实时插入。全新会话的第一条消息被挂起时，对话里暂时看不到暂停提示，但输入区快捷开关会在 4 秒轮询内显示「等待」，点击即可立即放行。
- **状态文件**：`$DSH_HOME/storages/peakvalley/state.json`（默认 `~/.dsh/storages/peakvalley/state.json`），只记录与默认值不同的会话开关，以及当前仍处于挂起状态的会话 id 列表（`{"version":1,"sessions":{"<session-id>":false},"parked":["<session-id>"]}`，无挂起时省略 `parked`），原子写入，文件损坏会被忽略并自动修复。

## 配置

在 profile 的 `cordis.patch.yml`（如 `~/.dsh/profiles/desktop/cordis.patch.yml`）里按插件行 `id: peakvalley` 覆盖配置：

```yaml
- id: peakvalley
  name: dsh-peakvalley
  config:
    # 下面都是默认值，按需修改
    enabled: true
    defaultSessionEnabled: true
    timezone: "Asia/Shanghai"
    peakDays: [1, 2, 3, 4, 5]          # 1=周一 … 7=周日
    peakWindows:
      - start: "09:00"
        end: "12:00"
      - start: "14:00"
        end: "18:00"
    holidaysEnabled: true
    builtinHolidays: true
    holidayDates: []                   # 追加的节假日，如 ["2026-12-25"]
    deepseekPattern: "deepseek"        # 匹配 provider 或 model 的不区分大小写子串
    messages:
      paused: "⏳ 峰时（{peakWindow}）已暂停处理，将于 {resumeAt} 进入谷时后自动继续。"
      resumed: "▶️ 已进入谷时，自动继续处理。"
      resumedManual: "▶️ 已关闭本会话的峰谷调度，继续处理。"
    tickMs: 30000                      # 兜底检查间隔（1000–3600000 毫秒）
```

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 插件总开关；关掉后峰时不再暂停任何会话，已挂起的立即放行 |
| `defaultSessionEnabled` | `true` | 未单独切换过的会话默认是否开启峰时暂停 |
| `timezone` | `"Asia/Shanghai"` | 时间表所用 IANA 时区 |
| `peakDays` | `[1,2,3,4,5]` | 可能有峰时的星期（1=周一 … 7=周日） |
| `peakWindows` | `09:00–12:00`、`14:00–18:00` | 每日峰时时段 `[start, end)`，当地时间；`end` 可写 `"24:00"` |
| `holidaysEnabled` | `true` | 是否把节假日日期全天按谷时处理 |
| `builtinHolidays` | `true` | 是否启用内置 2026/2027 法定节假日表 |
| `holidayDates` | `[]` | 额外按节假日处理的日期（`YYYY-MM-DD`） |
| `deepseekPattern` | `"deepseek"` | 识别 DeepSeek 的不区分大小写子串，同时匹配 `provider` 与 `model` |
| `messages.paused` | 见上 | 挂起提示模板，占位符 `{peakWindow}` `{resumeAt}` `{time}` `{date}` |
| `messages.resumed` | 见上 | 谷时自动恢复提示 |
| `messages.resumedManual` | 见上 | 手动关闭开关 / 关闭插件时放行的提示 |
| `tickMs` | `30000` | 兜底相位检查间隔（毫秒，范围 1000–3600000） |

缺失或格式不合法的配置值会回退到默认值，空的 `peakDays` / `peakWindows` 表示不设峰时；插件不会因配置写错而崩溃。

## HTTP 接口（快捷开关与面板卡片共用）

宿主的 `webServer` 上注册了前缀路由 `/peakvalley`（与 Web UI 同源、同一套登录 Cookie）：

- `GET /peakvalley/state?session=<sessionId>` → 当前状态 JSON（阶段、窗口、下次切换、已挂起数、开关、模型判定等）
- `POST /peakvalley/toggle`，JSON 体 `{"session":"<sessionId>","enabled":true|false}` → 切换并返回最新状态

## 兼容性与限制

- 不声明 `engines.dsh` 版本范围（已在 DSH 0.3.0-rc.3 / rc.4 / 0.4.0-alpha.1 上核对 `conversation.input.left` slot 与 props），不修改 DSH 核心、不依赖额外服务。
- 只在“新回合 / 新消息”的边界生效；已经在执行的回合（含工具调用及中途 steer 消息）不会被中断，这是设计目标而非缺陷。
- 如果挂起期间你主动停止生成（abort），该回合并不会继续；已写入的暂停提示会保留，不会再写入恢复提示。
- 避免在峰时更新、重载或卸载插件：卸载/重载会释放内存里已挂起的回合，使它们在峰时直接继续，且新加载的插件不会再拦截同一个 pre-step。
- 进程重启后的自动继续由插件启动补偿完成，见上文“行为细节 → 自动恢复”；极少数情况下（会话被删除、或磁盘状态文件丢失）无法补放行。
- 非 DeepSeek 模型会话完全不受影响。

## 开发与测试

```bash
npm install
npm test        # node --test：61 个用例（时间表运算、状态持久化、控制器状态机、重启补偿、system-head latch、client 双 slot/快捷开关共享状态、两字状态词与错误提示/重试、相对路径）
```

### 重启补偿的验证方法

在独立临时目录（不要碰 `~/.dsh`，也不要重启正在使用的 DSH）里可以复现：

```bash
export DSH_HOME=/tmp/pv-home
dsh --profile pvmk --from-default-profile headless --dump-config
dsh plugin --profile pvmk add ./dsh-peakvalley-0.2.0.tgz
# 1) 把 pvmk 的 cordis.patch.yml 配成全天峰时，后台运行一次 headless 提问并在挂起后 kill -9：
#    此时 state.json 出现 parked: ["<session-id>"]
# 2) 把 pvmk 改成谷时配置（或跨过峰时边界），用同一 DSH_HOME 重新启动/恢复该会话：
#    日志会依次出现恢复提示 user/message、"<原消息>"、step/start 和 request/header，说明已自动补放行
```

单测 `test/controller.test.mjs` 的 `recovery:` 用例覆盖了谷时立即唤醒、峰时等待边界、非 DeepSeek 跳过、关闭会话开关的行为。

目录结构：

```
index.js           宿主入口：Config schema、控制器接线、/peakvalley 路由与命令
client.js          浏览器端：输入区两字状态快捷开关 + 会话面板“峰谷调度”卡片（共享状态）
lib/config.js      默认配置、合并与 DeepSeek 判定
lib/schedule.js    纯时间逻辑：峰谷相位、下一个边界、节假日
lib/holidays.js    内置 2026/2027 法定节假日表
lib/store.js       会话开关持久化（JSON 原子写）
lib/controller.js  状态机：挂起/放行/宽限名单/提示
cordis.patch.yml   插件 bundle 行
icon.svg           插件图标（package.json ./icon）
docs/              插件详情页单图与说明（meta.detail）
locale/            中英文标题、描述与详情入口
test/              单元测试
```

## License

[MIT](./LICENSE)