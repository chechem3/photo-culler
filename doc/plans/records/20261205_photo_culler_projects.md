---
title: 照片筛选器：工程
summary: 一个照片文件夹就是一个工程：在电脑上选文件夹新建工程，工程名就是文件夹名，标记和筛选结果都跟着工程走；筛选结果放在照片文件夹旁边，名字是"时间戳 文件夹名 筛选结果"；电脑上可以切换工程，手机跟着电脑看当前工程
status: Done
class: L
type:
language: zh
packages: [src/server, src/web, src/shared, test, scripts, README.md]
requirements: [P1, P2, P3, P4, P5, P6]
tracker: pending
mr: https://github.com/chechem3/photo-culler/pull/2
---

## Why

这个人 2026-12-05 在手机上初步测试过照片筛选器之后，在会话里的原话：

> 第三个是现在没有工程的概念。其实可以在电脑端选择文件夹，新建一个工程，然后在工程里面去应用照片筛选的状态，这块设计一下

> 刚刚提的需求，你完善在 plan 里面，然后再继续开发

同一天追问后这个人的回答（原话）：

> 新建工程的时候，放在文件夹旁边，但是要搞一个时间戳，时间戳在前面。工程也就和文件夹名是一样

以及这个人在选项里选定的：工程和文件夹的关系是"一个文件夹一个工程"；筛选结果文件夹叫"时间戳 文件夹名 筛选结果"（例子 `20261205-2035 辰山植物园 筛选结果`）；时间戳记的是新建工程的时刻，之后每次"应用筛选"都写进同一个文件夹。

现状：工具一次只能盯着一个照片目录，由配置文件或启动参数决定，换目录要改配置再重启（计划 `photo_culler` 的第 2 节）。标记和缓存本来就是按照片目录分开存的，缺的是管理它们的入口。

来源：本会话（无外部链接）。本计划建立在 `photo_culler` 之上，那边的代码合并进默认分支之后再做这个。

## Ideas and options

- 在电脑端选择文件夹，新建一个工程
- 在工程里面应用照片筛选的状态：标记、分组、筛选结果都属于这个工程
- 一个文件夹一个工程，工程名就是文件夹名（这个人选的）
- 筛选结果放在照片文件夹旁边，名字是"时间戳 文件夹名 筛选结果"（这个人选的）
- 时间戳是新建工程的时刻，精确到分钟；之后每次"应用筛选"都写进同一个文件夹（这个人选的）

## Decision

一个工程就是一个照片文件夹。在电脑上选一个文件夹就能新建工程，工程的标记、分组、筛选结果都跟着这个文件夹走；电脑上可以切换工程，手机跟着电脑看当前工程。现有的用法不变：第一次运行时，现在用的照片目录自动变成第一个工程。

下面几处是按建议答案先写的取舍，标为**待确认**，批准这份计划才算定案：

1. 待确认：新建工程时筛选结果文件夹可以改，默认按规则生成（见"新建工程"一节）。
2. 待确认：当前打开的工程不能移除，要先切到别的工程；列表里至少留一个工程。
3. 待确认："选择文件夹"的窗口用系统自带的文件对话框（有地址栏，能粘贴路径），只在 Windows 上做；别的系统，或者窗口调不出来时，直接填路径。
4. 待确认：找不到文件夹的工程不做"重新指定位置"，只能移除以后重新新建。
5. 待确认：切换工程后，所有页面整体刷新一次。

### 目标与边界

| 需求 | 内容 |
|---|---|
| P1 | 在电脑上选一个照片文件夹新建工程，工程名就是文件夹名 |
| P2 | 一个文件夹只能有一个工程；各个工程的标记、分组、索引、筛选结果互相独立 |
| P3 | 筛选结果放在照片文件夹旁边，名字是"时间戳 文件夹名 筛选结果"，时间戳是新建工程的时刻 |
| P4 | 电脑上可以切换工程；同一时刻只有一个工程是打开的；手机跟着电脑看当前工程 |
| P5 | 现有的用法不变：第一次运行时把配置里的照片目录变成第一个工程 |
| P6 | 安全：新建、切换、移除只有电脑能做；移除不删任何东西；照片目录照旧只读 |

不在本计划内：一个工程里放多个文件夹；给工程改名（名字跟着文件夹走）；文件夹挪了位置以后"重新指定位置"；把几个工程的筛选结果合在一起；在手机上管理工程。

### 1. 工程是什么

- 一个工程 = 一个照片文件夹。工程名就是文件夹的名字，不能单独改。
- 工程只记三样：照片文件夹在哪、筛选结果放在哪、什么时候建的。标记、索引和缓存不用复制，它们本来就按照片文件夹的绝对路径分开存（计划 `photo_culler` 第 2 节），所以每个工程各有各的标记和分组，切回去还在。
- 一个文件夹只能建一个工程。判断"是不是同一个文件夹"用规范化以后的绝对路径（Windows 上不分大小写，斜杠方向不算差别）。
- 同一时刻只有一个工程是打开的，所有设备看到的是同一个工程。

### 2. 电脑上的界面

电脑顶栏的最左边是工程切换器：

```
┌──────────────────────────────────────────────────────────────────┐
│ [2026-12 辰山植物园 ▾]  照片筛选器      [全部|未标记|保留|删除]  分组 … │
│ 保留 12 · 删除 30 · 未标记 582       [家人一起筛] [应用筛选…] …      │
└──────────────────────────────────────────────────────────────────┘
```

点开是工程列表：

```
┌───────────────────────────────────────────────┐
│ 工程                                           │
│ ● 2026-12 辰山植物园   624 张 · 保留 12 · 未标记 582 │
│   2027 元旦           318 张 · 还没标过          │
│   2026 国庆           找不到文件夹：E:\照片\国庆     │
│ ───────────────────────────────────────────── │
│ ＋ 新建工程…                                    │
└───────────────────────────────────────────────┘
```

- 每一行是名字、张数、保留和未标记各多少；光标放上去显示文件夹的位置。`●` 是当前打开的工程。
- 张数和标记数来自各个工程自己的索引和标记文件；从没打开过、还没有索引的工程显示"还没打开过"。
- 找不到文件夹的工程标出来，点了给一句说明，切不过去。
- 不是当前工程的那一行，右边有"从列表移除"；点了先问一句"只是不再显示，照片和标记都不会删。移除吗？"
- 手机上没有这个列表，只在"菜单"里显示当前工程的名字。

### 3. 新建工程

点"新建工程…"：

```
┌──────────── 新建工程 ───────────────────────────────┐
│ 照片文件夹  [D:\照片\2027元旦            ] [选择文件夹…] │
│ 名字        2027元旦（跟着文件夹走，不用填）                  │
│ 筛选结果    D:\照片\20261225-0930 2027元旦 筛选结果   [改…]  │
│                                                      │
│                             [取消]  [创建并打开]        │
└──────────────────────────────────────────────────────┘
```

- 照片文件夹：点"选择文件夹…"，工具在电脑上调出系统的窗口选一个文件夹；也可以直接把路径填进去。填了以后立刻检查：文件夹在不在，是不是已经是别的工程。有问题当场说出来。文件夹里暂时没有照片也能建，放进去以后点"重新扫描"。
- 名字：自动取文件夹的名字。
- 筛选结果：按规则自动生成，放在照片文件夹的旁边（它的上一级目录里），名字是"时间戳 文件夹名 筛选结果"。时间戳是点"创建并打开"那一刻的本地时间，写成"年年年年月月日日-时时分分"。例如照片文件夹是 `D:\照片\辰山植物园`，2026-12-05 20:35 新建，就是 `D:\照片\20261205-2035 辰山植物园 筛选结果`。这个名字已经被人占了，就在后面加 `-2`、`-3`。想放别处，点"改…"换成别的位置。这个文件夹现在还不建，第一次"应用筛选"的时候才建。
- "创建并打开"：加进列表，马上切换过去，开始建索引，顶栏出现进度。之后每一次"应用筛选"都写进这个工程的筛选结果文件夹。
- 不让建的情况（都在窗口里说出来）：文件夹不存在；这个文件夹已经是工程了；筛选结果文件夹或状态目录在照片文件夹里面（原图只读）。

### 4. 切换、移除、找不到文件夹

- 切换：在列表里点另一个工程。正在整理照片（"应用筛选"还在跑）的时候先不让切，提示等它做完；别的操作随时可以切。切过去以后，这台电脑和所有手机的页面都自动刷新成新工程的内容。界面偏好也换成新工程自己的，偏好本来就是按照片目录分开存的。
- 移除：只是不再显示这个工程。照片、标记、筛选结果、缓存都原样留着；以后对同一个文件夹再新建，标记还在。当前打开的工程要先切走才能移除；列表里至少留一个工程。
- 找不到文件夹：照片文件夹被改名、挪走，或者移动硬盘没插，工程在列表里标成"找不到文件夹"，切不过去，可以移除。不做"重新指定位置"：照片挪了位置，按现有规则标记本来就对不上（计划 `photo_culler` 里 id 的算法）。

### 5. 启动和命令行

- 启动时打开上次用的工程。上次那个找不到文件夹，就打开列表里第一个找得到的；都找不到就空着，页面上只有工程列表和一句"打开一个工程，或者新建一个"。
- 第一次运行（还没有工程列表）：把配置文件里的照片目录变成第一个工程，名字取文件夹名，筛选结果的位置沿用配置文件里的（比如现在的 `筛选结果/`），不套用时间戳规则。所以已经装好的人什么都不会变。
- `--root <目录>`：打开这个文件夹的工程，列表里没有就新建一个，筛选结果按时间戳规则放在旁边。
- `--out <目录>`：只对这一次运行生效；如果是随 `--root` 新建了工程，就一起记进这个新工程。
- 启动时的校验照旧：筛选结果目录和状态目录不能在照片目录里面。

### 6. 接口

在计划 `photo_culler` 的接口之上增加：

| 接口 | 返回 |
|---|---|
| `GET /api/projects` | `{active: id 或 null, projects: [{id, name, photoRoot, outputDir, createdAt, lastOpenedAt, missing, total, keep, reject}]}`。`missing` 是找不到文件夹；`total`、`keep`、`reject` 来自各工程自己的索引和标记文件，没有索引时 `total` 是 `null` |
| `POST /api/projects`（仅电脑） | 体 `{photoRoot, outputDir?}`，`outputDir` 不给就按规则生成。成功返回切换后的列表（同 `GET`）。文件夹不存在、已经是工程、筛选结果或状态目录在照片文件夹里，都是 400 |
| `POST /api/projects/:id/open`（仅电脑） | 切换过去，返回列表。没这个工程 404；它的文件夹找不到 400；正在整理照片 400，当前工程不变 |
| `POST /api/projects/:id/forget`（仅电脑） | 从列表移除，返回列表。它是当前打开的工程，或列表里只剩它一个，都是 400 |
| `POST /api/pick-folder`（仅电脑） | 调出系统的选择文件夹窗口，返回 `{path}`；取消了是 `{path: null}`；这个系统上做不了是 `{path: null, unsupported: true}` |
| `GET /api/health` | 多一项 `project: {id, name}`；没有打开的工程时是 `null`。其余不变 |
| `GET /api/events` | 多一种事件 `project`：`{id, name}`，电脑切换了工程。其余三种不变 |

没有打开的工程时，照片、会话、分组、标记这些接口都返回空，图片接口返回 404；"应用筛选"返回 400。

### 7. 安全边界

- 新建、切换、移除、调出选择文件夹窗口，都只有电脑能做；手机调这些接口是 403。手机只看当前工程。
- 照片目录照旧只读。新建工程不往照片文件夹里写任何东西：筛选结果文件夹在旁边，而且第一次"应用筛选"才建。
- 工程列表存在状态目录，原子写（先写临时文件再改名）。
- 移除工程不删任何文件。

### 名词解释

- 工程：本工具里的说法，指"一个照片文件夹，加上它的筛选结果放哪"。比如一次出游拍的照片放在一个文件夹里，就是一个工程。
- 对话框：系统弹出来的小窗口，比如选文件、选文件夹的那种。

## Detailed design

### Tech stack

全部沿用计划 `photo_culler` 的选型，不新增依赖。只多用到一样系统自带的东西：

| 层面 | 选型 | 版本 | 用途 | 理由 |
|---|---|---|---|---|
| 系统的"选择文件夹"窗口 | Windows PowerShell 加 Windows Forms（都是 Windows 自带的） | 5.1（本机 5.1.26100） | 在电脑上调出系统的对话框，选一个文件夹 | 不加依赖。2026-12-05 实测：本机从 Node 里调 PowerShell，能加载并建出对话框对象，线程也是弹窗要求的单线程单元（STA）；真正弹出来的效果在实现时实测。备选：Electron 的原生对话框，属于后续打包阶段，现在用不上 |

给没接触过的人：PowerShell 是 Windows 自带的脚本工具；Windows Forms 是它里面现成的一套窗口控件，对话框就是从那里来的。

### Architecture

实线是调用，箭头上的字是传过去的东西；虚线是读写文件或调用系统程序。

```mermaid
flowchart TB
    PC(["电脑浏览器"])
    Phone(["家人手机"])
    subgraph api["接口层"]
        APP["app<br/>路由，静态页面，鉴权，错误处理"]
        EV["events<br/>服务端推送"]
    end
    subgraph project["工程"]
        PRJ["projects<br/>工程列表：读写，新建、切换、移除的规则"]
        WS["workspace<br/>当前打开的工程：建和收起 indexer、marks、apply"]
        OP["opener<br/>调系统的选择文件夹窗口"]
    end
    subgraph core["业务，都属于当前打开的工程"]
        IDX["indexer"]
        MK["marks"]
        AP["apply"]
    end
    ST["storage<br/>状态目录，原子写"]
    Projects[(projects.json)]
    Photos[("各工程的照片文件夹，只读")]
    Out[("各工程的筛选结果文件夹")]
    Dialog["系统的选择文件夹窗口"]

    PC -->|"HTTP，127.0.0.1"| APP
    Phone -->|"HTTP，局域网地址，带 Cookie"| APP
    APP -->|"每次请求取当前工程"| WS
    APP -->|"列表、新建、切换、移除"| PRJ
    APP -->|"选文件夹"| OP
    APP -->|"切换了工程"| EV
    PRJ -->|"打开这个工程"| WS
    PRJ -->|"读写列表"| ST
    ST -.-> Projects
    WS --> IDX
    WS --> MK
    WS --> AP
    OP --> Dialog
    IDX -.-> Photos
    AP -.-> Out
```

页面里的模块：

```mermaid
flowchart LR
    PC(["电脑上的使用者"])
    Phone(["家人的手机"])
    subgraph web["页面，src/web"]
        APPV["App.vue<br/>顶栏放工程切换器；收到 project 事件整页刷新"]
        PS["ProjectSwitcher.vue<br/>工程切换器和列表"]
        NP["NewProjectDialog.vue<br/>新建工程"]
        COMP["composables<br/>useApi、useEvents"]
    end
    SRVAPP["服务端的 app"]
    PC --> APPV
    Phone --> APPV
    APPV --> PS
    PS --> NP
    PS -->|"列表、切换、移除、选文件夹"| COMP
    NP -->|"新建"| COMP
    COMP -->|"HTTP 请求"| SRVAPP
    SRVAPP -->|"服务端推送 project"| COMP
```

新建工程：

```mermaid
sequenceDiagram
    participant U as 使用者
    participant P as 电脑页面
    participant A as app
    participant R as projects
    participant O as opener
    participant W as workspace
    U->>P: 新建工程…，点"选择文件夹…"
    P->>A: POST /api/pick-folder
    A->>O: pickFolder()
    O-->>A: 选中的路径，或者取消
    A-->>P: path
    U->>P: 点"创建并打开"
    P->>A: POST /api/projects，photoRoot
    A->>R: create，photoRoot
    alt 文件夹不存在、已经是工程、筛选结果在照片文件夹里
        R-->>A: 拒绝，说明原因
        A-->>P: 400
    else 可以建
        R->>R: 名字取文件夹名，筛选结果按时间戳规则生成
        R->>R: 写 projects.json，记为当前工程
        R->>W: open，工程
        W->>W: 收起原来的 indexer，给新工程建 indexer、marks、apply
        W->>W: 开始扫描
        R-->>A: 列表
        A->>A: 广播 project 事件
        A-->>P: 列表
        P->>P: 整页刷新，加载新工程
    end
```

切换工程（手机跟着切）：

```mermaid
sequenceDiagram
    participant U as 使用者
    participant P as 电脑页面
    participant H as 手机页面
    participant A as app
    participant R as projects
    participant W as workspace
    participant E as events
    U->>P: 在列表里点另一个工程
    P->>A: POST /api/projects/id/open
    A->>A: 不是电脑来的请求就 403
    A->>A: 正在整理照片就 400，当前工程不变
    A->>R: open，id
    alt 没有这个工程，或者它的文件夹找不到
        R-->>A: 404 或 400
        A-->>P: 说明原因，当前工程不变
    else 可以切
        R->>R: 记下当前工程和打开时间，写 projects.json
        R->>W: open，工程
        W->>W: 收起旧的，建新的，开始扫描
        R-->>A: 列表
        A->>E: 广播 project 事件
        E-->>P: project
        E-->>H: project
        P->>P: 整页刷新
        H->>H: 整页刷新
    end
```

启动，以及找不到文件夹的时候：

```mermaid
sequenceDiagram
    participant M as main
    participant S as server
    participant R as projects
    participant W as workspace
    participant P as 页面
    M->>S: startServer，Config
    S->>R: 读 projects.json
    alt 还没有工程列表
        R->>R: 把配置里的照片目录变成第一个工程
    else 给了 --root
        R->>R: 找这个文件夹的工程，没有就新建
    else 有列表
        R->>R: 上次打开的工程；它找不到文件夹就取第一个找得到的
    end
    R->>W: open，工程；一个都打不开就不开
    W->>W: 建 indexer、marks、apply，开始扫描
    S->>S: 监听 127.0.0.1
    P->>S: GET /api/health
    S-->>P: project 是谁；没有打开的工程就是 null
    alt 没有打开的工程
        P->>P: 只显示工程列表和一句提示
    else 有
        P->>P: 照常加载照片
    end
```

### Directory structure

只列新增和改动的部分，其余见计划 `photo_culler`。

```
photo-culler/
  src/
    server/
      projects.ts            新增：工程列表的读写，新建、切换、移除的规则，时间戳命名
      workspace.ts           新增：当前打开的工程（建、收起；切换时排队，一次只切一个）
      server.ts              改：通过 workspace 取当前工程，不再在启动时定死
      app.ts                 改：工程接口、project 事件、health 带当前工程
      opener.ts              改：多一个 pickFolder()
      config.ts              改：--root、--out 的含义
    web/
      App.vue                改：顶栏放工程切换器；收到 project 事件整页刷新
      components/
        ProjectSwitcher.vue  新增：工程切换器和列表
        NewProjectDialog.vue 新增：新建工程
    shared/
      types.ts               改：Project、工程列表、project 事件
  test/
    projects.test.ts         新增：规则
    workspace.test.ts        新增：切换时排队，收起旧的
    web/ProjectSwitcher.test.ts、web/NewProjectDialog.test.ts   新增
  scripts/
    acceptance.ts            改：加工程的验收项
  .photo-culler/projects.json   工程列表，不进 git
```

### Modules and data

只列新增和改动的模块，其余见计划 `photo_culler`。

| 模块 | 职责 | 对外接口 | 依赖谁 |
|---|---|---|---|
| `server/projects` | 工程列表的读写（原子写）；第一次运行时把配置里的目录变成第一个工程；新建、切换、移除的规则；时间戳命名；判断文件夹找得到、是不是同一个文件夹；算列表里的张数和标记数 | `createProjects({stateDir, now?}) → { list(), create(photoRoot, outputDir?), open(id), forget(id), startup(config), active() }` | storage |
| `server/workspace` | 当前打开的工程：给它一个工程，收起旧的、建新的 indexer、marks、apply 并开始扫描；切换排队；报告是不是正在整理照片 | `createWorkspace({stateDir, events, applyRunning}) → { current(), open(project), close(), busy() }` | indexer、marks、apply |
| `server/opener` | 原有三项，加一项：调出系统的选择文件夹窗口 | `pickFolder() → 路径 或 undefined` | — |
| `server/server` | 原有职责，改为：启动时请 projects 定好要打开的工程，交给 workspace；把 workspace 交给 app | `startServer(options) → {url, close()}` | projects、workspace、app、auth、events、lan |
| `server/app` | 原有职责，改为：每次请求从 workspace 取当前工程；多出工程的接口、`project` 事件；`health` 带当前工程 | `createApp(deps) → Hono` | workspace、projects、opener、auth、events、lan、grouping |
| `server/config` | 原有职责；`--root`、`--out` 的含义按第 5 节 | `loadConfig(argv, baseDir) → Config` | — |
| `web/components/ProjectSwitcher.vue` | 顶栏的工程切换器和列表；"新建工程…"入口；移除前先问一句 | 属性：列表；事件：切换、移除、新建 | composables |
| `web/components/NewProjectDialog.vue` | 新建工程：选文件夹或填路径，显示名字和筛选结果的位置，可以改；报错说在窗口里 | 属性：是否打开；事件：关闭、建好了 | composables |
| `web/App.vue` | 原有职责，加：顶栏放工程切换器（手机放在菜单里显示工程名）；收到 `project` 事件整页刷新；没有打开的工程时只显示工程列表 | — | 各组件、composables |
| `web/composables/useApi`、`useEvents` | 多出工程接口的调用和 `project` 事件 | `projects()`、`createProject()`、`openProject()`、`forgetProject()`、`pickFolder()`；`handlers.project` | — |

`projects` 的规则部分不依赖别的模块，也不读写全局状态，所以能单独测试。

关键数据结构：

- 工程列表存在状态目录的 `projects.json`（原子写）：`{version: 1, activeId, projects: [{id, name, photoRoot, outputDir, createdAt, lastOpenedAt}]}`。时间都是 ISO 8601。
- 工程的 `id` 是新建时随机生成的 12 位十六进制，和路径无关。"是不是同一个文件夹"另用规范化后的绝对路径判断（`storage.normalizeAbsPath`：Windows 上不分大小写，斜杠统一成正斜杠）。
- 标识什么时候失效：工程靠 `photoRoot` 找文件夹。文件夹改名、移动、换盘符以后找不到，列表里 `missing` 为真。工程从列表移除以后，它的标记、缓存、筛选结果还在原来的地方，只是没有工程指向它们。
- `missing`、`total`、`keep`、`reject` 都是每次读列表时算出来的，不存：当前打开的工程问 workspace，别的工程读它自己的 `cache/<名字空间>/index.json` 和 `marks/<名字空间>.json`，读不到就是 `total: null`。
- 时间戳：本地时间，写成 `YYYYMMDD-HHmm`，例如 `20261205-2035`。筛选结果文件夹的全名是 `<时间戳> <文件夹名> 筛选结果`，在照片文件夹的上一级目录里；重名依次加 `-2`、`-3`。
- 接口的数据类型加在 `src/shared/types.ts`：`Project`、`ProjectList`；`Health` 多 `project`；`ServerEvent` 多一种 `{ type: 'project'; data: { id: string; name: string } }`。
- 浏览器里的界面偏好不变，键名 `photo-culler:prefs:<名字空间>`，名字空间跟着当前工程的照片目录走，所以每个工程各有一份。

常量（加进 `src/shared/constants.ts`）：

| 常量 | 值 | 用在哪 |
|---|---|---|
| 工程列表的文件名 | `projects.json`，版本 1 | `projects`、`storage` |
| 工程 id | 12 位十六进制 | `projects` |
| 时间戳格式 | `YYYYMMDD-HHmm`，本地时间 | `projects` |
| 筛选结果文件夹名 | `<时间戳> <文件夹名> 筛选结果`，重名加 `-2`、`-3` | `projects` |

接口的错误码沿用计划 `photo_culler`：400 参数不合法或现在做不了，401 没登录，403 只有电脑能做，404 没有这个工程。

## Acceptance checks

AC-P1 到 AC-P7、AC-P9 由 `npm run check` 执行，照片都用临时目录里的合成 JPG；AC-P8、AC-P10 是人工走查，步骤写在 README 里。

| ID | 检查 | 期望结果 |
|---|---|---|
| AC-P1 | 用一个空的状态目录启动（配置里的照片目录不变），`GET /api/projects` | 列表里正好一个工程：名字是配置里照片目录的文件夹名，`outputDir` 等于配置里的；`active` 是它；`GET /api/photos`、`POST /api/marks`、`POST /api/apply` 照常可用 |
| AC-P2 | `POST /api/projects {photoRoot: 临时照片目录 A}`，看列表和 `/api/photos`；给 A 里的一张标保留；再建一个工程 B 并切过去 | A 在列表里并且是当前工程，`/api/photos` 是 A 的照片；`outputDir` 在 A 的上一级目录里，文件夹名符合 `^\d{8}-\d{4} A 筛选结果$`，此刻还没有建出来；B 的照片里看不到 A 的标记；切回 A，A 的标记还在 |
| AC-P3 | 同一个文件夹再建一次；建一个不存在的文件夹；建时把 `outputDir` 指到照片文件夹里面；状态目录在照片文件夹里面 | 都是 400，带着说明原因的 `error`；列表没有变 |
| AC-P4 | `POST /api/projects/:id/open` 切换；另一个客户端连着 `/api/events`；然后重启服务 | 照片和标记跟着换；另一个客户端 1 秒内收到 `project` 事件；重启后 `GET /api/projects` 的 `active` 是最后切换到的那个 |
| AC-P5 | `POST /api/projects/:id/forget` 移除一个不是当前的工程；再试着移除当前工程；列表里只剩一个时再试着移除 | 第一个成功：列表少一个，它的照片目录、标记文件、筛选结果文件夹都没变；后两种 400 |
| AC-P6 | 把一个不是当前的工程的照片文件夹改名；把当前工程的文件夹改名后重启服务 | 第一步：列表里它 `missing` 为真，切换过去 400，当前工程不受影响；第二步：启动后打开的是列表里第一个找得到的工程，都不是的话 `active` 是 `null`、`/api/photos` 返回 `[]`、`POST /api/apply` 返回 400 |
| AC-P7（预期 FAIL 用例） | 已登录的局域网来源调用 `POST /api/projects`、`POST /api/projects/:id/open`、`POST /api/projects/:id/forget`、`POST /api/pick-folder` | 都是 403；列表不变；不弹出任何窗口 |
| AC-P8 | 人工，Windows：电脑页面点"新建工程…"，再点"选择文件夹…" | 弹出系统的窗口，有地址栏；选中一个文件夹后路径填进输入框；取消则输入框不变。做不了的系统上按钮不显示，只能填路径 |
| AC-P9 | 用 `--root <临时照片目录>` 和空的状态目录启动 | 打开的是这个目录的工程，名字是文件夹名，筛选结果按时间戳规则；再加 `--out <目录>` 启动，这个工程的 `outputDir` 就是那个目录 |
| AC-P10 | 人工走查，电脑加手机：顶栏切换工程；新建工程的对话框走一遍 | 切换后电脑页面刷新成新工程，手机页面 1 秒内也变成新工程；列表里的张数和标记数和页面顶栏对得上；新建后立刻进到新工程并开始建索引 |
| AC-P11 | `npm run lint`、`npm run build`、`npm test`、`npm run check`（原有的 15 项加本计划新增的各项） | 全部通过；运行前后照片目录的文件数和总字节数不变 |

## Steps

1. 规则与数据：`shared/types.ts` 加类型和常量；`server/projects.ts`（列表读写、第一次运行、新建、切换、移除、时间戳命名、判重、找不到文件夹）；`server/opener.ts` 加 `pickFolder()`。测试覆盖 AC-P1、P3、P5、P6 里规则的部分，`pickFolder` 只测"不是 Windows 就返回做不了"和"调系统程序的那一步被正确调用"。
2. 运行中切换：`server/workspace.ts`；`server.ts` 改成通过它取当前工程；`app.ts` 加工程的接口、`project` 事件，`health` 带当前工程。测试覆盖 AC-P2、P4、P5、P6、P7、P9。
3. 页面：`ProjectSwitcher.vue`、`NewProjectDialog.vue`，接进 `App.vue`；`useApi`、`useEvents` 跟着加。组件测试。
4. 验收与文档：`scripts/acceptance.ts` 加 AC-P1 到 AC-P7、AC-P9；README 加"工程"一节和 AC-P8、AC-P10 的走查步骤。
5. 用内置浏览器走查 AC-P8、AC-P10，修发现的问题。

## Result

PR #2（https://github.com/chechem3/photo-culler/pull/2），2026-12-06 合并。自动项全过：417 个测试、lint 和 build、`npm run check` 23 项（含 AC-P1 到 AC-P7、P9），照片目录前后一个字节未变。走查中修掉 5 处，其中一处和计划不符（选文件夹的窗口换成了带地址栏的那种）。人工项里 AC-P10 用内置浏览器走查通过；AC-P8（亲手点"选择文件夹…"）和 AC-P10 的真机部分实现方没有验证，由需求人合并时自行决定。
