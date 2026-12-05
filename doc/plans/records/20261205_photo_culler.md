---
title: 照片筛选器
summary: 本地网页应用：电脑上用网格和大图（可缩放到 100%）预览照片，键盘标记保留/删除，连续拍摄的相似照片自动归组；家人可用手机通过局域网一起标记并实时同步，手机上能一键打开原图；结果落成"保留""待删除"文件夹
status: Done
class: L
type:
language: zh
packages: [src/server, src/web, src/shared, test, scripts]
requirements: [R1, R2, R3, R4, R5, R6, R7, R8, R9]
tracker: pending
mr: https://github.com/chechem3/photo-culler/pull/1
---

## Why

这个人 2026-12-05 在会话里的原话：

> 更新完成后，需要做一个基于外部的照片筛选器。
>
> 原始想法是：出去玩的话看了很多照片，想筛选出哪些是好的需要留着，哪些可以删除或者标记为不需要。
>
> 你先设计一下，目标是能够让我们在外部很自然地预览、放大查看这些照片，并筛选出哪些需要、哪些不需要。
>
> 最好情况下，可以帮我把这些照片做一些筛选，比如连续拍了好几张照片，将相似的景色放在一个组里面。

同一天看过初稿后的反馈（原话）：

> 1.在外部预览 是 在 web 预览，但是保留一个系统文件夹，文件的方式也同时保留
> 2. 在这个项目里面，先放在当前目录下，这样可以快速地去调试和测试。等全部完成以后，照片也都按照我讲的方式用这个工具筛选完，到时候帮我推到我的 GitHub 主页里面
> 3. 那你确认一下这个运行时ESM是什么东西？可以引入 web 框架，因为引入外部框架的话，会让这个代码维护变得更简单。你再检查，你再确认一下吧
> 4. EXIF sharp 这两个是什么东西？

> 1. 先放在当前目录便于调试和测试我的意思是照片不要进 GitHub，只是把开发的这个工具放在 GitHub，你先帮我起个 GitHub 项目的名字，我待会儿会创建好这个项目，然后告诉你

> 好，你再调研一下，假设这个工具写好以后，如果需要打包成独立的应用程序，看怎么做比较好，补充一下这部分的设计

> 这个还要考虑我手机使用的场景。比如说，我在家里的局域网里，用电脑开起来，然后其他家人就可以在手机上通过局域网的方式去设置和调整

同一天在手机上做过初步测试后的反馈（原话）：

> 手机那边的初步测试显示，大逻辑是没有问题的。有两个需要和你讨论：
> 第一个，现在手机那边默认打开的图片，放大之后长按下载好像不是原图，这块是否能改成原图？
>
> 刚刚提的需求，你完善在 plan 里面，然后再继续开发

针对"长按保存的不是原图"，给了三个办法（加"原图"按钮、手机也加载原图、两个都要），这个人选了"加原图按钮"。同一段话里的另外两项，左右滑动翻图是缺陷，已经修掉；"工程"另见计划 `photo_culler_projects`。

同一天后来又说（原话）：

> 这个名字也不要叫“出游筛选器”了，就叫“照片筛选器”

来源：本会话（无外部链接）。照片在工作目录 `原始照片/DCIM/`（Fuji X100V JPG，624 张，8GB）。

## Ideas and options

- 在外部（聊天之外）自然地预览、放大查看照片
- 筛选出需要保留的 / 可以删除或标记为不需要的
- 连续拍了好几张时，把相似的景色放进一个组
- 以网页预览为主，系统文件夹、文件的方式同时保留
- 可以引入 web 框架，让代码维护更简单（这个人在 Vue、React、全栈框架里选了 Vue 3）
- 照片不进 GitHub，GitHub 上只放开发出来的工具
- 工具写好以后如果需要，打包成独立的应用程序
- 在家里用电脑开起来，家人用手机通过局域网来设置和调整
- 手机上长按保存，想存到的是原图（这个人在三个办法里选了"加一个原图按钮"）
- 名字就叫"照片筛选器"，不叫"出游照片筛选器"（这个人 2026-12-05 要求改的）

## Decision

名字：这个工具叫**照片筛选器**。这是这个人 2026-12-05 要求改的，原来叫"出游照片筛选器"。页面上、浏览器标签页上、启动时打印的提示里、README 的标题，都按新名字。

这个人的反馈已经全部落实：网页预览为主、文件方式并存，见第 7 节；引入框架，见第 1 节和 Detailed design；手机通过局域网一起标记，见第 6 节；手机上拿原图，见第 6 节；照片不进 GitHub，见"开发与发布安排"；打包成独立应用，见第 9 节。技术栈、目录、模块怎么连的细节写在后面的 Detailed design。

下面几处是按建议答案先写的取舍，标为**待确认**，批准这份计划才算定案：

1. 待确认："应用筛选"和两个系统入口只在电脑上可用，手机端只做浏览和标记（第 6 节）。
2. 待确认：手机上不加载原图，最高放大到 3200px 预览（第 6 节）。2026-12-05 补充：原图改由"原图"按钮在新标签页里打开，大图本身照旧只加载预览图，这条不变。
3. 待确认：手机登录一次即可，工具重启后要重新登录（第 6 节）。
4. 待确认："保留"默认复制到 `保留/`，"删除"默认移动到 `待删除/`（第 7 节）。
5. 待确认：打包方向选 Electron（第 9 节）。

### 目标与边界

| 需求 | 内容 |
|---|---|
| R1 | 自然地预览、放大查看：网格 → 大图 → 缩放到 100% 看细节 |
| R2 | 每张照片可标为保留 / 删除，刷新和重启后不丢，可按标记筛选 |
| R3 | 连续拍摄的相似照片自动归为一组，灵敏度可调 |
| R4 | 筛选结果落成真实的文件夹和文件：`保留/`、`待删除/`、清单，网页方式和文件方式并存 |
| R5 | 可指向任意外部照片目录复用，不写死本次的目录 |
| R6 | 原图安全：工具不修改、不物理删除原图 |
| R7 | 可发布：仓库里只有代码和文档，照片、缓存、筛选结果都不入库 |
| R8 | 可打包：服务能作为函数被启动、不依赖工作目录，日后可以低成本打包成独立应用 |
| R9 | 局域网多设备：电脑上开启后，家人用手机连同一个 Wi-Fi 就能浏览和标记，标记实时同步 |

不在本计划内：并排对比视图、星级评分、把标记写回 XMP、把跨时段的相似照片并进组、物理删除文件、JPEG 以外的格式（RAW、HEIC、视频）、打包成本身（设计见第 9 节，等工具完成后再单独立项）。

### 1. 形态与关键取舍

本地网页应用：`npm install` 之后 `npm start`，启动一个 Node 进程，同时提供接口和打包好的页面，并自动打开浏览器 `http://127.0.0.1:8787`。按这个人的要求引入成熟框架，不再用零依赖的裸 JavaScript。电脑和手机共用同一套页面，按屏幕宽度和是否触屏切换布局与手势。

选型的结论：前后端统一用 TypeScript；界面用 Vue 3 + Vite；接口用 Hono；图片处理用 sharp；读拍摄信息用 exifreader；测试用 Vitest。每一项是什么、为什么是它、备选是谁，见 Detailed design 的 Tech stack。

版本约束：TypeScript 取 6.0.x，不用最新的 7.0，因为 typescript-eslint 目前只支持到 6.0。

### 2. 配置与运行方式

- 默认配置：`photoRoot: "原始照片"`、`outputDir: "筛选结果"`、`stateDir: ".photo-culler"`、`port: 8787`。命令行 `--root <目录> --out <目录> --port <端口> --lan --no-open` 可覆盖（R5）。
- `.photo-culler/` 里分三样：`cache/`（索引、缩略图、预览图，可随时删掉重建）、`marks/`（标记，独立于缓存，清缓存不丢标记）、`lan.json`（局域网口令）。缓存和标记按 `photoRoot` 绝对路径的哈希分名字空间，换目录互不串。
- 启动校验：`outputDir`、`stateDir` 不得位于 `photoRoot` 之内，否则报错退出（R6）。
- 常用命令：`npm run dev` 同时启动接口（改动自动重启）和页面（热更新），调试用；`npm run build` 做类型检查并打包到 `dist/`；`npm start` 单进程运行并在浏览器打开（没有构建产物时先自动构建）；`npm test`、`npm run lint`、`npm run check` 分别是测试、代码规范、验收。
- 为打包预留的约束（R8）：`server.ts` 导出 `startServer(options)`，返回 `{url, close}`；`main.ts` 只负责解析命令行并调用它。页面文件按代码文件自身的位置定位，不依赖"当前工作目录"；配置、状态目录一律解析成绝对路径；端口允许传 0（由系统随机分配）。

### 3. 索引与图片接口

- 扫描 `photoRoot` 下 `.jpg`、`.jpeg`（递归、不分大小写），始终排除 `outputDir` 与 `stateDir`；其它格式忽略并计数。
- 每张照片的 id = 相对路径 SHA-1 的前 16 位。接口只认 id，不接受任何路径（R6）。
- 元数据：拍摄时间 = EXIF 的 `DateTimeOriginal` + `OffsetTimeOriginal`，缺失时退回文件修改时间并标注 `timeSource`；另有宽、高、方向、曝光时间、光圈、ISO。
- 派生图都保持比例、按 EXIF 方向转正：缩略图长边 480px（索引时生成），预览图分两级，1600px（索引时生成）和 3200px（第一次用到时生成），都存入缓存。
- 相似度特征：转正后解码到长边 ≤ 640px、灰度、面积平均成 16×16，共 256 字节。
- 增量：按"相对路径 + 大小 + 修改时间"判断新增 / 变更 / 消失，启动时先加载旧索引再后台补齐。
- 后台队列并发 4，顺序是特征 → 缩略图 → 预览图；页面正在请求的图片插队优先生成，所以冷启动也能边建边看，特征算完后组自动出现。

| 接口 | 返回 |
|---|---|
| `GET /api/health` | `{ok, namespace, isHost, lan: {enabled}}` |
| `GET /api/progress` | `{total, indexed, thumbs, previews, failed, done}` |
| `GET /api/photos` | 按拍摄时间升序：`[{id, rel, name, size, width, height, orientation, takenAt, timeSource, exif}]` |
| `GET /api/sessions` | `[{start, end, count}]`，相邻两张间隔超过 20 分钟即分段 |
| `GET /api/groups?threshold=0.85` | `[[id, …], …]`，只含 2 张及以上的组 |
| `GET /api/photos/:id/similar?threshold=0.85&limit=8` | `[{id, score}]`，不限时间的相似照片，排除同组 |
| `GET /img/thumb/:id`、`GET /img/preview/:id?size=1600 或 3200`、`GET /img/original/:id` | JPEG；id 不在索引内返回 404 |
| `GET /api/marks`、`POST /api/marks` | `{marks: {id: {mark, by, at}}}`，`by` 是设备名，`at` 是标记时间；POST 体 `{ids, mark, by}`，`mark` 为 `null` 表示取消标记 |
| `GET /api/events` | 服务端推送：`marks`（哪些照片的标记变了）、`progress`、`lan` |
| `GET /api/lan`、`POST /api/lan`（仅电脑） | 读取和开关局域网模式：`{enabled, pin, addresses: [{ip, url}], online}`；POST 体 `{enabled}` 或 `{newPin: true}` |
| `POST /api/lan/login` | 体 `{pin}`，口令正确返回 200 并写入 Cookie |
| `POST /api/apply`（仅电脑） | 体 `{keepMode: "copy" 或 "move", moveRejects, dryRun}`，返回 `{copied, moved, skipped, errors}` |
| `POST /api/open/:id`（仅电脑） | 用系统默认看图程序打开原图（Windows：`explorer.exe <路径>`） |
| `POST /api/reveal/:id`（仅电脑） | 在资源管理器里定位到原图（Windows：`explorer.exe /select,<路径>`） |
| `POST /api/rescan`（仅电脑） | 重新扫描（照片有增减后用） |

参数不合法一律返回 400。"仅电脑"和登录规则见第 6、8 节。

### 4. 相似分组

- 相似度 = 两张 16×16 特征的归一化互相关（NCC，取值 −1 到 1）。
- 候选对 = 拍摄时间差不超过 60 秒的任意两张（不限相邻）。相似度达到阈值就连边，取连通分量，2 张及以上成为一个组；组内时间跨度超过 300 秒时按时间顺序切开。
- 阈值分三档，在界面上切换：严格 0.92 / **标准 0.85（默认）** / 宽松 0.72。
- 间隔超过 60 秒的相似照片不进组，只在大图预览里以"相似照片"缩略条提示，可点击跳转。

对本次 624 张的实测（阈值的校准依据）：

| 阈值 | 组数 | 入组张数 | 肉眼抽查对应的含义 |
|---|---|---|---|
| 0.92 严格 | 51 | 125 | 几乎一模一样的重拍 |
| 0.85 标准 | 71 | 193 | 同一机位重拍（合影多拍几张挑一张） |
| 0.72 宽松 | 94 | 297 | 同一场景、略有重新构图 |
| 低于 0.65 | — | — | 开始混入不同画面 |

三个取舍都来自数据：相邻两张间隔超过 60 秒的，相似度最高只有 0.65，所以窗口取 60 秒；只比较相邻两张会漏掉 26 对被中间一张隔开的相似照片，所以用连通分量；这批照片没有同一秒内的连拍（最密也是 1–2 秒一张），所以分组主要靠画面相似度，而不是连拍节奏。

### 5. 界面（电脑）

```
┌───────────────────────────────────────────────────────────────┐
│ 照片筛选器      [全部|未标记|保留|删除]   分组: 严格 (标准) 宽松  │
│ 保留 0 · 删除 0 · 未标记 624      [家人一起筛] [应用筛选…] [?]  │
│ ▾ 12月4日 16:22–18:20 · 326 张                                  │
│ [▣][▣][▣✓][▣✗][▣ ×3][▣][▣][▣][▣][▣]…                           │
└───────────────────────────────────────────────────────────────┘
点开后是全屏大图：DSCF7220.JPG · 17:05 · f/2 1/250 ISO640 · 212/624
  组内 3 张: [▣][▣●][▣]      相似照片（其它时段）: [▣][▣]
  [保留 P] [删除 X] [100%] [系统看图软件打开 O] [定位文件 Shift+O]
```

- 网格：按会话分段，标题是日期、时间段和张数。缩略图默认 200px 宽（可调 120–320），保持原比例不裁切，进入视口才加载。
- 组的显示：组的封面加角标 `×N`；组里已有"保留"的那张就用它当封面并带 ✓。点封面进入大图并定位到该组；封面角上的小箭头可在网格里展开、收起成员。
- 大图：先出 1600px 预览。滚轮以鼠标位置为中心缩放，双击在"适应窗口"和 100% 之间切换，可拖动平移，最大 400%。屏幕上的显示尺寸超过预览图的像素数、或按 `1` 时才加载原图（R1）。在同一组内翻看时保留缩放位置，方便比较同一处细节；翻到组外回到"适应窗口"。
- 标记角标在网格和大图里都有，顶部实时计数，可只看"未标记 / 保留 / 删除"（R2）。

### 6. 局域网与手机使用（R9）

场景（这个人的原话）：在家里用电脑把工具开起来，家人用手机连同一个 Wi-Fi 来设置和调整。

- 开关在电脑上：顶栏的"家人一起筛"按钮，默认关闭，此时只有本机能访问（见第 8 节）。开启后服务在每个局域网地址上各加一个监听，关闭时移除。也可以用启动参数 `--lan` 直接开启。
- 进入方式：电脑页面显示二维码和地址 `http://<电脑的局域网 IP>:8787`。手机扫码直接进入；手动打开地址的，输入 6 位数字口令进入。口令保存在状态目录，重新启动工具后不变，电脑上可以更换。手机登录一次即可，工具重启后要重新登录。
- 权限：手机端可以浏览、缩放、标记（保留 / 删除 / 取消）、按标记筛选、切换分组灵敏度。会改动文件或系统的操作只在电脑上可用："应用筛选"、系统看图软件打开、资源管理器定位、重新扫描、局域网开关本身。手机界面不显示这些入口，接口对局域网来源直接拒绝（403）。
- 实时同步：任何设备上的标记变化，服务端立刻推送给所有在线设备，角标和计数即时更新。每条标记都记下是哪台设备、什么时候标的，大图里可以看到；同一张照片以最后一次操作为准。
- 各自的界面偏好（筛选条件、灵敏度、缩略图大小、标记后是否自动跳下一张）只保存在各自设备的浏览器里，不互相影响。
- 手机界面：和电脑同一套页面。窄屏下网格 3 列，顶栏收进菜单；大图为全屏；手势是左右滑动翻图、双指捏合缩放、单指拖动平移、双击在"适应窗口"和放大之间切换；底部固定一排按钮：关闭、保留、删除、取消标记、原图。组内胶片条和"相似照片"条在大图里横向滚动。
- 手机上不加载原图：手机浏览器解码 2600 万像素的原图很吃内存，个别机型还会失败，所以手机端只用 1600px 和 3200px 两级预览，缩放到 3200px 的像素为限（约为原图的一半）。电脑端仍然可以加载原图看 100%。
- 手机上怎么拿到原图（2026-12-05 按这个人在手机上测试后的要求补的）：长按保存下来的就是屏幕上显示的那张图，也就是 3200px 的预览图；要长按就存到原图，只能让手机把原图加载进大图，这正是上一条要避免的。所以改成在手机大图的底部放一个"原图"按钮：点它，浏览器在一个新标签页里打开这张原图的文件，在那里长按存下来的就是真正的原图（文件名、字节数和原文件一样）。大图本身照旧只加载预览图，内存上的顾虑不变。电脑上已经有 100% 和"系统看图软件打开"，不放这个按钮。
- 电脑页面显示当前在线的设备数。首次开启时 Windows 会询问是否允许 Node.js 访问网络，需要点"允许"，否则手机连不上（写进 README）。

```
手机（竖屏）                       电脑顶栏点开"家人一起筛"
┌──────────────┐                 ┌────────────────────────────────┐
│ 照片筛选器     │                 │ 家人一起筛 · 已开启 · 2 台在线   │
│ [全部▾][标准▾]│                 │ [二维码]  http://192.168.1.5:8787│
│ [▣][▣][▣✓]   │                 │          口令 483920            │
│ [▣✗][▣×3][▣] │                 │ [更换口令] [关闭]                │
└──────────────┘                 └────────────────────────────────┘
```

### 7. 应用筛选与系统入口

"应用筛选"只在电脑上可用。标完之后点"应用筛选…"弹出确认框，先"预览（不写入）"列出将复制、移动的清单，再"执行"。执行后得到三个真实的文件，可以直接在资源管理器里继续用（R4）：

- `筛选结果/保留/`：所有"保留"的照片。默认是复制过来，保留原文件名（重名时加父目录名前缀）和修改时间；也可以改成"移动"。
- `筛选结果/待删除/`：所有"删除"的照片，默认移到这里。只在同一磁盘内移动，随时可以移回。
- `筛选结果/筛选清单.csv`：文件、拍摄时间、标记、标记来源设备；UTF-8 带 BOM。

工具没有物理删除动作。"待删除"里的照片由这个人自己在资源管理器里处理（R6）。

两个系统入口（仅电脑），方便和文件方式来回切换：

- `O`：用系统默认看图程序打开当前原图。
- `Shift+O`：在资源管理器里定位到当前文件。

| 快捷键 | 作用 | 快捷键 | 作用 |
|---|---|---|---|
| `←` `→` | 上一张 / 下一张 | `P` / `X` / `U` | 保留 / 删除 / 取消标记（之后自动跳下一张） |
| `Enter` / `Esc` | 打开 / 关闭大图 | `Shift+P` | 只留这张：当前标保留，组内其余标删除 |
| 滚轮、`+` `-` | 缩放 | `Shift+X` | 整组标删除 |
| `0` / `1` | 适应窗口 / 100% | `G` | 展开或收起当前组 |
| `O` / `Shift+O` | 系统看图软件打开 / 资源管理器定位 | `?` | 快捷键帮助 |

焦点在按钮或滑块上时，方向键不翻图。

### 8. 安全边界（R6、R7、R9）

- 默认只监听 `127.0.0.1`；只有打开"家人一起筛"才监听局域网地址。
- 来自本机回环地址（`127.0.0.1`）的请求视为电脑端，不需要口令。其它来源必须带着登录后的 Cookie，否则返回 401。登录时同一地址 1 分钟内错 5 次，就拒绝该地址 5 分钟。
- 所有接口只认索引内的 id；`outputDir`、`stateDir` 不得在照片目录内。
- 写盘只发生在 `outputDir` 和 `stateDir`。标记文件原子写（先写临时文件再改名）。
- `POST /api/apply` 默认 `dryRun: true`，必须显式传 `false` 才写盘。
- `.gitignore` 排除照片目录、`筛选结果/`、`.photo-culler/`、`dist/`、`node_modules/`；验收里有一条专门核对仓库内没有任何照片。

### 9. 打包成独立应用（工具完成后的后续阶段）

目标（假设将来需要）：没装 Node.js 的人也能双击运行；首次运行选择照片文件夹；数据存在用户目录；Windows 优先。打包本身不在本计划里，等工具完成后再单独立项，这里只定方向，并让现在的实现不给它添障碍（R8）。

结论：**选 Electron**（配合 electron-builder）。备选是 **Node 单文件可执行程序 + 系统浏览器窗口**。不选 Tauri。

| 方案 | 做法 | 优点 | 代价 | 结论 |
|---|---|---|---|---|
| Electron + electron-builder | Electron 的主进程启动现有服务，窗口加载页面。sharp 的原生文件按其官方说明从 asar 包里解包 | 真正的桌面窗口、原生的"选择文件夹"对话框、安装包和便携版、可自动更新；全部是 TypeScript，现有代码全部复用；打包后的应用同样带局域网模式 | 体积大、内存高（安装包约 100MB 量级，估计值，届时实测）；Electron 大版本更新频繁 | 选它 |
| Node 单文件可执行程序 + Edge 应用窗口 | 服务和页面打进一个 exe，启动后用 Edge 的"应用窗口"模式显示页面，不带浏览器内核 | 不带浏览器内核，不加新框架 | Node 官方标注"仍在积极开发"；原生库要先释放到磁盘再加载；关掉窗口不等于退出程序，要另写退出逻辑；依赖系统自带浏览器 | 备选：只想要一个自己用的绿色 exe 时选它 |
| Tauri 2 + Node 旁车程序 | Rust 外壳加系统 WebView，Node 服务作为"旁车"可执行文件一起打包 | 外壳小、内存低 | 要装 Rust 工具链（本机没有），变成两套工具链；旁车文件要按平台改名，环节多，维护更难 | 不选 |

依据（2026-12-05 查官方文档和本机）：

- sharp 官方安装文档给出了 electron-builder 的写法：`asarUnpack: ["**/node_modules/sharp/**/*", "**/node_modules/@img/**/*"]`，预编译的原生库可直接用于 Electron，不需要重新编译。
- Node 官方文档：单文件可执行功能的状态是"1.1 积极开发中"；默认只能加载内建模块，文件系统上的模块要用 `createRequire()`；原生插件要作为资源打进程序、运行时写到磁盘后再加载。
- 本机：有 Edge，没有 Rust 工具链。当前版本：Electron 45.6.1、electron-builder 26.18.0。
- 构建环境：Electron 的 Windows 安装包 159MB，本机直连 GitHub 约 2MB/s，走 npmmirror 镜像约 5MB/s，都可用。

后续阶段要做的事（届时另写计划）：

- `electron/main.ts`：启动服务、开窗口、关掉窗口就退出、只允许开一个实例、原生的"选择照片文件夹"对话框并把路径交给服务。
- 首次运行的"选择照片文件夹"界面：网页版用输入路径加最近目录，桌面版用原生对话框。
- electron-builder 配置：Windows 安装包（NSIS）和便携版、图标、`asarUnpack`、发布到 GitHub Releases。
- 代码签名先不做。未签名的程序第一次运行时 Windows 会有 SmartScreen 提示。

### 开发与发布安排

- 照片永远不进 GitHub。GitHub 仓库里只放开发出来的工具（代码和文档）；开发期间工具和照片放在同一个文件夹，只是为了方便拿真实照片调试（R7）。
- 远端仓库是 `git@github.com:chechem3/photo-culler.git`（这个人 2026-12-05 创建），按 gsw 流程推送。

### 名词解释

- 运行时：真正执行代码的程序，这里指 Node.js（版本 22）。
- ESM：JavaScript 官方的模块写法，用文件里的 `import` / `export` 把代码拆成多个文件，对应旧写法 `require`。用了 TypeScript 和 Vite 之后默认就是它，不需要额外设置。
- EXIF：相机写进照片文件里的拍摄信息，比如拍摄时间、照片方向、光圈、快门、ISO。本工具用它来排序和分段，并据此把竖拍的照片转正。
- sharp：Node 里处理图片的库，负责把 8–17MB 的原图缩成缩略图和预览图。
- Cookie：浏览器替网站记住的一小段信息。手机输入一次口令后，服务端用 Cookie 记住这台设备已登录。
- 服务端推送（SSE）：服务器在有新变化时主动通知页面的一种标准方式。
- Electron：把浏览器内核和 Node 打包在一起、用来做桌面应用的框架。VS Code 就是它做的。
- asar：Electron 把许多文件打成一个包的归档格式。

## Detailed design

这一节给实现者照着起工程用：用什么、放哪里、模块怎么连。对外行为以上面的 Decision 为准。

### Tech stack

| 层面 | 选型 | 版本 | 用途 | 理由 |
|---|---|---|---|---|
| 运行时 | Node.js | 22（本机 v22.22.3） | 执行服务端代码 | 本机已有；sharp 要求 20.9 以上 |
| 语言 | TypeScript | 6.0 | 前后端统一的开发语言 | 给 JavaScript 加类型，改错地方在编译期就报错。不用最新的 7.0：代码检查工具 typescript-eslint 目前只支持到 6.0 |
| 类型检查 | vue-tsc | 3.4 | 检查 `.vue` 文件里的类型 | Vue 官方工具，和 TypeScript 6.0 搭配实测通过 |
| 服务端运行 | tsx | 4.23 | 直接运行 `.ts`，服务端不用单独编译 | 实测直接启动。备选：先编译成 JavaScript 再运行，开发时每次改动多一步 |
| 前端框架 | Vue 3 | 3.5 | 把界面写成组件 | 这个人在三个方案里选了它。备选 React 19.3：要留意 Hook 规则，弹窗和状态常要再选配套库 |
| 前端构建 | Vite + @vitejs/plugin-vue | 8.4 / 6.1 | 开发时热更新，使用时打包页面 | 实测打包 0.14 秒。备选：全栈框架 Nuxt 4.7 或 Next.js 16.5，概念多、构建重，本地小工具用不上 |
| 后端框架 | Hono + @hono/node-server | 4.13 / 2.1 | 路由、Cookie、服务端推送、取请求来源地址 | 轻量、TypeScript 优先；这几项能力都已实测。备选 Express 5.3：最经典，但类型和参数校验要自己另配 |
| 参数校验 | zod + @hono/zod-validator | 4.6 / 0.9 | 校验请求参数 | 实测参数不合法时自动返回 400 |
| 图像处理 | sharp | 0.35 | 缩略图、两级预览、相似度特征 | 实测 26MP JPG：缩略图约 120ms、1600px 预览约 160ms、3200px 预览约 225ms。备选 ffmpeg（本机已有）：它是独立程序，要由服务端逐张调用，集成和出错处理更麻烦 |
| EXIF 读取 | exifreader | 4.57 | 读拍摄时间、方向、曝光参数 | 纯 JS，实测能读 X100V 的拍摄时间和时区。备选：sharp 自带的元数据只给方向和尺寸，拍摄时间要自己解析原始字节 |
| 实时同步 | 服务端推送 SSE（Hono 的 `streamSSE` + 浏览器自带的 `EventSource`） | 随 Hono，浏览器内置 | 把标记变化推给所有设备 | 单向推送够用，不加依赖；实测能收到事件。备选 WebSocket：要自己管连接和重连，多一个依赖 |
| 二维码 | qrcode | 1.5 | 把地址和口令画成二维码 | 纯 JS；实测能生成图片。备选：不画二维码，手机手输地址和口令 |
| 测试 | Vitest + @vue/test-utils + happy-dom | 5.1 / 2.6 / 21.0 | 单元测试和组件测试 | 实测通过，含测试内调用 sharp、挂载 Vue 组件 |
| 代码规范 | ESLint + typescript-eslint + eslint-plugin-vue + Prettier | 10.16 / 8.74 / 10.13 / 3.10 | 找出可疑写法，统一代码格式 | 实测通过 |
| 打包（后续阶段，未实测） | Electron + electron-builder | 45.6 / 26.2 | 做成桌面应用 | 见第 9 节。备选：Node 单文件可执行程序 |

以上版本是 2026-12-05 查到的当前版本。除最后一行外都在本机用临时目录里的最小工程实测过：依赖安装约 2.5 分钟，类型检查 3 秒，打包 0.14 秒，页面和静态资源响应 2–6 毫秒，测试与代码规范检查通过；服务端推送、Cookie 登录、按来源地址区分电脑和手机、二维码生成也各自实测通过。

给没接触过的人：TypeScript 是带类型标注的 JavaScript；Vite 是把页面代码整理成浏览器能直接用的文件的工具；Hono 是服务端接收网页请求的小框架；zod 用来检查传进来的参数对不对；SSE 是服务器主动把新消息推给页面的标准方式；Vitest 是跑测试的工具。

### Architecture

实线是调用，箭头上的字是传过去的东西；虚线是读写文件或调用系统程序。

服务端的模块和外部边界：

```mermaid
flowchart TB
    PC(["电脑浏览器"])
    Phone(["家人手机"])
    MAIN["main<br/>解析命令行，启动服务，打开浏览器"]
    SRV["server<br/>组装各模块，监听地址"]
    subgraph api["接口层"]
        APP["app<br/>路由，静态页面，鉴权，错误处理"]
        AUTH["auth<br/>区分电脑端和手机端，口令，Cookie"]
        EV["events<br/>服务端推送"]
        LAN["lan<br/>局域网开关，口令，地址，在线数"]
    end
    subgraph core["业务"]
        IDX["indexer<br/>扫描，增量，后台队列"]
        IMG["images<br/>缩略图，预览，特征"]
        GRP["grouping<br/>会话，相似度，分组"]
        MK["marks<br/>标记读写"]
        AP["apply<br/>复制，移动，清单"]
        OP["opener<br/>调系统程序"]
    end
    subgraph base["基础"]
        CFG["config<br/>读配置，校验"]
        ST["storage<br/>状态目录，原子写"]
    end
    Photos[("原始照片，只读")]
    Out[("筛选结果")]
    State[(".photo-culler")]
    Sys["系统看图软件、资源管理器、默认浏览器"]

    PC -->|"HTTP，127.0.0.1"| APP
    Phone -->|"HTTP，局域网地址，带 Cookie"| APP
    MAIN -->|"读取并校验"| CFG
    MAIN -->|"Config"| SRV
    MAIN -->|"打开浏览器"| OP
    SRV -->|"组装"| APP
    SRV -->|"组装"| AUTH
    SRV -->|"组装"| EV
    SRV -->|"组装"| LAN
    SRV -->|"启动扫描"| IDX
    SRV -->|"取状态目录"| ST
    APP --> AUTH
    APP -->|"有变化时广播"| EV
    APP --> LAN
    APP --> IDX
    APP --> GRP
    APP --> MK
    APP --> AP
    APP --> OP
    AUTH -->|"取口令"| LAN
    LAN -->|"在线设备数"| EV
    LAN -->|"读写口令"| ST
    IDX --> IMG
    IDX -->|"索引和缓存"| ST
    MK -->|"标记文件"| ST
    AP -->|"按 id 找文件"| IDX
    AP -->|"读标记"| MK
    Photos -.-> IDX
    Photos -.-> IMG
    Out -.-> AP
    State -.-> ST
    OP --> Sys
```

页面里的模块，以及它们怎么用接口：

```mermaid
flowchart LR
    PC(["电脑上的使用者"])
    Phone(["家人的手机"])
    subgraph web["页面，src/web"]
        APPV["App.vue<br/>全局状态，电脑或手机布局，顶栏计数"]
        GRID["PhotoGrid.vue<br/>网格"]
        LB["Lightbox.vue<br/>大图预览"]
        LANP["LanPanel.vue<br/>家人一起筛"]
        AD["ApplyDialog.vue<br/>应用筛选"]
        COMP["composables<br/>useApi、useEvents、useMarks、usePreferences"]
    end
    SRVAPP["服务端的 app<br/>接口和图片"]
    LS[("浏览器 localStorage")]

    PC --> APPV
    Phone --> APPV
    APPV --> GRID
    APPV --> LB
    APPV --> LANP
    APPV --> AD
    GRID -->|"照片、组、标记、偏好"| COMP
    LB -->|"标记、相似照片、偏好"| COMP
    LANP -->|"开关、口令"| COMP
    AD -->|"预览、执行"| COMP
    COMP -->|"HTTP 请求"| SRVAPP
    SRVAPP -->|"服务端推送"| COMP
    COMP -.->|"本设备的界面偏好"| LS
```

主流程（第一次在电脑上使用）：

```mermaid
sequenceDiagram
    participant U as 使用者
    participant P as 页面
    participant A as app
    participant I as indexer
    participant G as grouping
    participant M as marks
    U->>P: 打开 http://127.0.0.1:8787
    P->>A: GET /api/photos
    A->>I: listPhotos()
    I-->>A: 照片列表，后台可能还在补齐
    A->>G: splitSessions(photos)
    G-->>A: 会话
    A-->>P: 照片和会话
    loop 缩略图进入视口
        P->>A: GET /img/thumb/id
        A->>I: thumb(id)
        alt 缓存里有
            I-->>A: 直接读文件
        else 还没有
            I->>I: 插到后台队列最前面，生成
            I-->>A: JPEG
        end
        A-->>P: 图片
    end
    U->>P: 打开大图，按 P 标为保留
    P->>A: POST /api/marks
    alt 请求来自手机且没登录
        A-->>P: 401
    else 参数不合法
        A-->>P: 400
    else 正常
        A->>M: set，ids、keep、设备名
        M-->>A: 变化的 id
        A->>A: 广播 marks 事件
        A-->>P: 200
    end
    U->>P: 应用筛选，先预览再执行
    P->>A: POST /api/apply
    alt 请求来自手机
        A-->>P: 403，手机不能执行
    else 请求来自电脑
        A-->>P: 清单或执行结果
    end
```

后台任务（启动后的索引队列，页面请求可以插队）：

```mermaid
sequenceDiagram
    participant S as server
    participant I as indexer
    participant G as images
    participant T as storage
    participant A as app
    S->>I: scan()
    I->>T: 读旧索引
    I->>I: 按大小和修改时间找出新增、变更、消失
    par 后台队列，并发 4
        loop 每张待处理的照片
            I->>G: 特征，然后缩略图，然后 1600px 预览
            G-->>I: 结果
            I->>T: 写缓存文件，每批原子写索引
            I->>I: 更新进度
        end
    and 同时响应页面请求
        A->>I: 要缩略图或预览图，缓存里没有
        I->>I: 插到队列最前面
        I-->>A: 生成后返回
    end
    Note over I,T: 中途退出或断电：下次启动按大小和修改时间重做没完成的
```

并发（多台设备同时标记）：

```mermaid
sequenceDiagram
    participant A1 as 手机甲
    participant X as app
    participant M as marks
    participant E as events
    participant H as 电脑页面
    participant B as 手机乙
    A1->>X: POST /api/marks，标为删除
    X->>X: 来自局域网，Cookie 有效
    X->>M: set，ids、reject、手机甲
    M->>M: 写入文件，同一张以最后一次为准
    M-->>X: 变化的 id
    X->>E: broadcast，marks，ids
    par
        E-->>H: marks 事件
    and
        E-->>B: marks 事件
    end
    H->>X: GET /api/marks
    X-->>H: 最新标记
    B->>X: GET /api/marks
    X-->>B: 最新标记
```

失败恢复（写文件失败、执行筛选时个别文件失败）：

```mermaid
sequenceDiagram
    participant X as app
    participant M as marks
    participant T as storage
    participant P as apply
    X->>M: set
    M->>T: 先写临时文件，再改名
    alt 写入失败
        T-->>M: 报错，原文件没被碰
        M-->>X: 失败
        X-->>X: 返回 500
        X->>X: 广播 marks，各设备回到文件里的状态
    else 写入成功
        M-->>X: 变化的 id
    end
    X->>P: run，dryRun 为 false
    loop 逐个文件
        alt 复制或移动失败
            P->>P: 记进 errors，继续下一个
        else 成功
            P->>P: 计数
        end
    end
    P-->>X: copied、moved、errors
    X->>X: 提示执行后重新扫描
```

### Directory structure

```
photo-culler/
  package.json               依赖和六个命令：dev、build、start、test、lint、check
  photo-culler.config.json   配置：照片目录、输出目录、状态目录、端口
  vite.config.ts             页面构建配置；开发时把 /api、/img 转发给接口
  tsconfig.json              TypeScript 配置
  eslint.config.mjs          代码规范配置
  README.md                  安装、使用、家人一起筛、快捷键、两份走查清单
  src/
    server/                  服务端，一个模块一个文件（见模块表）
    web/
      App.vue                根组件
      main.ts                页面入口
      components/            PhotoGrid、Lightbox、LanPanel、ApplyDialog
      composables/           useApi、useEvents、useMarks、usePreferences
    shared/
      types.ts               接口的数据类型，前后端共用
      constants.ts           阈值、会话间隔、图片尺寸等常量
  test/                      Vitest 测试，每个模块一个 <模块名>.test.ts
  scripts/
    acceptance.ts            验收脚本（npm run check）
  doc/plans/                 计划
  dist/                      页面构建产物，不进 git
  原始照片/                   这个人的照片，不进 git
  筛选结果/                   应用筛选的输出，不进 git
  .photo-culler/             状态目录：cache、marks、lan.json，不进 git
  node_modules/              依赖，不进 git
```

### Modules and data

| 模块 | 职责 | 对外接口 | 依赖谁 |
|---|---|---|---|
| `server/main` | 解析命令行，读配置，启动服务，打开浏览器，收到退出信号时收尾 | `main(argv)` | config、server、opener |
| `server/server` | 组装各模块并监听地址；返回地址和关闭函数 | `startServer(options) → {url, close()}` | app、auth、events、lan、indexer、storage |
| `server/config` | 合并默认值、配置文件、命令行；校验；把三个目录解析成绝对路径 | `loadConfig(argv, baseDir) → Config` | — |
| `server/storage` | 状态目录的布局、名字空间、原子写 | `namespace(photoRoot)`、`readJson(file)`、`writeJsonAtomic(file, data)` | — |
| `server/app` | Hono 路由表、静态页面、鉴权中间件、统一错误处理 | `createApp(deps) → Hono` | auth、events、lan、indexer、grouping、marks、apply、opener |
| `server/auth` | 按来源地址区分电脑端和手机端；口令登录、Cookie 会话、输错限速 | `isHost(ctx)`、`login(pin, addr) → 是否成功`、`sessionMiddleware` | lan |
| `server/lan` | 局域网模式的开关：按地址增减监听、口令的生成、保存、更换、地址列表、在线数 | `createLan({ listenOn, listenOff, port }) → { enable, disable, status, newPin }` | events、storage |
| `server/events` | 服务端推送：维护连接，广播三类事件，统计在线数 | `handler(ctx)`、`broadcast(type, data)`、`clientCount()` | — |
| `server/indexer` | 扫描与增量、后台队列（并发 4，页面请求插队）、索引持久化、进度 | `scan()`、`rescan()`、`listPhotos()`、`progress()`、`thumb(id)`、`preview(id, size)`、`originalPath(id)` | images、storage |
| `server/images` | 用 sharp 做缩略图、两级预览、16×16 特征；用 exifreader 读拍摄信息。全项目只有这里用这两个库 | `readExif(path)`、`feature16(path)`、`makeThumb(path)`、`makePreview(path, size)` | — |
| `server/grouping` | 纯函数：排序、会话切分、相似度、连通分量分组、相似照片 | `splitSessions(photos)`、`ncc(a, b)`、`groups(photos, threshold)`、`similar(id, photos, threshold, limit)` | — |
| `server/marks` | 标记的读写（原子写），记下设备和时间 | `all()`、`set(ids, mark, by) → 变化的 id` | storage |
| `server/apply` | 预览、复制保留项、移动删除项、导出清单 | `run(options) → ApplyResult` | indexer、marks |
| `server/opener` | 调系统程序：默认看图软件、资源管理器定位、默认浏览器 | `openImage(path)`、`reveal(path)`、`openUrl(url)` | — |
| `web/App.vue` | 根组件：加载照片、会话、组、标记；决定电脑或手机布局；顶栏计数 | 通过属性把数据交给各组件，通过事件接收操作 | 各组件、composables |
| `web/components/PhotoGrid.vue` | 网格：会话分段、懒加载缩略图、组封面与角标、展开成员、按筛选显示 | 属性：照片、会话、组、标记、筛选；事件：打开某张 | composables |
| `web/components/Lightbox.vue` | 大图：缩放平移、键盘与触屏手势、组内胶片条、相似照片条、标记按钮、系统入口按钮、手机上的"原图"按钮（链接到 `/img/original/:id`，新标签页打开） | 属性：当前照片；事件：关闭 | composables |
| `web/components/LanPanel.vue` | "家人一起筛"面板：二维码、地址、口令、在线数、开关、更换口令 | — | composables |
| `web/components/ApplyDialog.vue` | 应用筛选：预览清单、确认、执行、显示结果 | 属性：是否打开；事件：关闭 | composables |
| `web/composables/` | `useApi` 封装接口调用；`useEvents` 连服务端推送并自动重连；`useMarks` 保存标记状态并乐观更新；`usePreferences` 保存本设备的界面偏好 | `useApi()`、`useEvents(handlers)`、`useMarks(namespace)`、`usePreferences()` | — |

`grouping`、`images`、`config`、`storage` 不依赖别的模块，也不读写全局状态，所以能单独测试。

关键数据结构：

- `Photo`（索引里的一条，存在 `index.json`）：`id`、`rel`（相对照片目录的路径）、`size`、`mtimeMs`、`width`、`height`、`orientation`、`takenAt`（带时区的 ISO 时间）、`timeSource`（`exif` 或 `mtime`）、`exif`（曝光时间、光圈、ISO）、`feature`（256 字节的 base64）。
- 标识怎么来、什么时候失效：
  - 照片的 `id` = 照片相对路径的 SHA-1 前 16 位。照片改名、移动或换了照片目录，`id` 就变了，旧标记对不上，视为一张新照片。路径不变但文件被替换时 `id` 不变，靠"大小 + 修改时间"发现要重新生成派生图。
  - 名字空间 = 照片目录绝对路径的 SHA-1 前 12 位。缓存目录和标记文件名里都带它，换目录互不串。
  - 手机的登录会话存在服务端内存里，服务重启即失效，所以要重新登录。
- 持久化文件（都在状态目录，原子写）：
  - `cache/<名字空间>/index.json`：`{version, photos: Photo[]}`。
  - `cache/<名字空间>/thumbs/<id>.jpg`、`cache/<名字空间>/previews/<id>-1600.jpg`、`cache/<名字空间>/previews/<id>-3200.jpg`。
  - `marks/<名字空间>.json`：`{version, marks: {<id>: {mark, by, at}}}`，`mark` 是 `keep` 或 `reject`。照片不在了，条目保留，照片移回来后标记恢复生效。
  - `lan.json`：`{pin}`。
- 配置：`photo-culler.config.json` 的形状是 `{photoRoot, outputDir, stateDir, port}`。命令行优先于配置文件，三个目录都解析成绝对路径。
- 接口的数据类型定义在 `src/shared/types.ts`（照片、会话、进度、标记、局域网状态、执行请求和结果、事件负载），前后端共用同一份。
- 推送事件三种：`marks`（数据是变化的 `id` 列表）、`progress`（同 `/api/progress`）、`lan`（`{enabled, online}`）。
- 浏览器里的偏好存在各自浏览器的 localStorage，键名 `photo-culler:prefs:<名字空间>`，内容是筛选条件、灵敏度档位、缩略图宽度、是否自动跳下一张、本设备的名字。
- `筛选清单.csv`：列固定为 `file,takenAt,mark,by`，UTF-8 带 BOM。

常量（`src/shared/constants.ts`）：

| 常量 | 值 | 用在哪 |
|---|---|---|
| 缩略图长边 | 480px，JPEG 质量 82 | `images.makeThumb` |
| 预览长边 | 1600px（索引时生成）、3200px（按需），质量 85 | `images.makePreview` |
| 相似度特征 | 长边 ≤ 640px 解码，灰度，16×16 面积平均 | `images.feature16` |
| 会话间隔 | 20 分钟 | `grouping.splitSessions` |
| 分组候选窗口 | 60 秒 | `grouping.groups` |
| 组内跨度上限 | 300 秒 | `grouping.groups` |
| 分组阈值 | 严格 0.92、标准 0.85、宽松 0.72 | `grouping`、页面 |
| 后台队列并发 | 4 | `indexer` |
| 缩略图显示宽度 | 默认 200px，可调 120–320 | 页面 |
| 局域网口令 | 6 位数字 | `lan`、`auth` |
| 口令限速 | 1 分钟内错 5 次，拒绝该地址 5 分钟 | `auth` |

接口的错误码：400 参数不合法，401 没登录，403 只有电脑能做，404 id 不在索引内，429 输错口令过多，500 其它错误（返回 `{error}`）。

## Acceptance checks

| ID | 检查 | 期望结果 |
|---|---|---|
| AC-1 | `npm run lint`、`npm run build` | 都通过（代码规范、类型检查、打包） |
| AC-2 | `npm test` | 全部通过：索引器（扫描、增量、排除目录、拍摄时间回退）、相似度与分组、标记、应用筛选、口令登录与权限、实时同步、接口的非法输入 |
| AC-3 | `npm start` 后访问 `http://127.0.0.1:8787/` | 页面返回 200 且为 HTML，页面上的名字是"照片筛选器"；`/api/health` 返回 `{ok: true, isHost: true, lan: {enabled: false}}` |
| AC-4 | `npm run check`：清掉缓存后启动，轮询 `/api/progress` | 从启动到 `/api/photos` 返回非空数组不超过 3 秒；索引 5 分钟内 `done: true`；`total` 等于 `原始照片` 里的 JPG 数（当前 624） |
| AC-5 | `GET /api/photos`、`GET /api/sessions` | 624 条、按拍摄时间升序、全部 6240×4160；8 个会话，张数依次为 25 / 22 / 62 / 34 / 46 / 7 / 326 / 102 |
| AC-6 | 取 DSCF7001、DSCF7094、DSCF7483 的缩略图、1600px 预览、3200px 预览、原图 | 均 200 且为 `image/jpeg`；3200px 预览长边为 3200，首次请求后缓存，第二次请求不超过 50ms；原图 `Content-Length` 等于原文件大小；DSCF7094（方向标记为 8）的缩略图和预览图是竖向；缓存命中时缩略图响应不超过 20ms |
| AC-7 | `GET /api/groups?threshold=0.85` | 组数 65–78、入组 180–205 张（实测 71 / 193）；DSCF7220 与 DSCF7222 同组；DSCF7120 与 DSCF7123 同组（中间隔两张）；DSCF6745 与 DSCF6746 不同组 |
| AC-8 | 同上，阈值 0.92 与 0.72 | 0.92：45–57 组、110–135 张（实测 51 / 125）；0.72：88–100 组、280–315 张（实测 94 / 297） |
| AC-9 | `GET /api/photos/<DSCF7238 的 id>/similar?threshold=0.85` | 含 DSCF7283 和 DSCF7466；这三张两两不同组 |
| AC-10 | `POST /api/marks` 标 3 张保留、1 张删除，重启服务后 `GET /api/marks`；再 POST `mark: "delete"` | 重启后 4 条标记一致，每条带设备名和时间；非法值返回 400，标记文件内容不变 |
| AC-11 | 临时照片目录（5 张合成 JPG）加临时输出目录：3 张保留、2 张删除，`POST /api/apply` 用默认参数（复制保留、移动删除）先 `dryRun: true` 再 `false` | 预览返回 3 张待复制、2 张待移动，且不写盘；执行后 `保留/` 有 3 个文件，大小和修改时间同原文件，原位置这 3 张仍在；`待删除/` 有 2 个文件，原位置这 2 张已不在；`筛选清单.csv` 有 5 行数据 |
| AC-12 | 同上目录改用 `keepMode: "move"` 执行，再把文件移回原处并 `POST /api/rescan` | 3 张保留照片进了 `保留/`，原位置不再有；没有任何文件被物理删除；移回后标记与原来一致 |
| AC-13（预期 FAIL 用例） | 非法输入：`GET /img/original/..%2Fpackage.json`、`POST /api/open/<不存在的 id>`、`POST /api/reveal/<不存在的 id>`、`GET /api/groups?threshold=abc`、把输出目录配到照片目录内后启动；已登录的局域网来源调用 `POST /api/apply`、`POST /api/lan` | 全部被拒绝（404 / 404 / 404 / 400 / 启动报错 / 403 / 403），不读出文件、不调起程序、不写任何文件 |
| AC-14 | `npm run check` 运行前后对比 `原始照片` | 文件数与总字节数完全一致 |
| AC-15 | `git ls-files` | 不含任何 `.jpg`、`.jpeg`，也不含 `原始照片/`、`筛选结果/`、`.photo-culler/`、`dist/`、`node_modules/` 下的文件 |
| AC-16 | 浏览器走查（电脑，browser-use，按 README 的操作清单） | 网格 3 秒内开始出图并可滚动；`←` `→` 翻图；滚轮放大到 100% 后拖动流畅；`P` / `X` 后角标和计数即时更新并跳到下一张；切换三档灵敏度后组的角标数量随之变化；组封面能展开成员；`O` 调起系统看图程序打开当前原图；`Shift+O` 在资源管理器里定位到当前文件 |
| AC-17 | 局域网模式：`POST /api/lan {enabled: true}`，然后用本机的局域网 IP（不是 127.0.0.1）访问 | `/api/lan` 返回口令和地址；未登录访问 `/api/photos` 返回 401；`POST /api/lan/login` 口令正确后返回 200 并带 Cookie，此后 `/api/photos` 返回 200；连续 5 次口令错误后返回 429；关闭后该地址无法连接。本机没有局域网 IP 时这项标为"跳过" |
| AC-18 | 实时同步：两个客户端同时连着 `/api/events`，其中一个 `POST /api/marks` | 另一个在 1 秒内收到 `marks` 事件；随后两边 `GET /api/marks` 一致，这条标记带有设备名和时间 |
| AC-19 | 手机走查（真实手机，连同一个 Wi-Fi） | 扫码后直接进入；网格可滚动；左右滑动翻图、双指缩放、双击放大都可用；点"保留""删除"后电脑页面 1 秒内更新；手机上看不到"应用筛选"和系统入口；手机上的大图只请求预览图，不请求原图 |
| AC-20 | 可打包约束（R8）：在项目根以外的目录、用 `--port 0` 启动 | 启动输出里给出实际地址；页面返回 200，接口正常 |
| AC-21 | 手机布局下的大图：`test/web/Lightbox.test.ts` 的组件测试，加上手机走查 | 底部有"原图"按钮，它是指向 `/img/original/<id>` 的链接，在新标签页打开；点它之前页面没有请求过原图（AC-19 不变）；电脑布局下没有这个按钮；手机上点它，在新标签页里长按能存下原图（文件大小和原文件一样） |

## Steps

1. 脚手架（照 Detailed design 起工程）：`package.json` 与各项配置、`.gitignore`、`photo-culler.config.json`、`config` 与 `storage`、`startServer(options)` 与只做命令行解析的 `main`、`app` 的骨架（托管 `dist/`、`/api/health`），以及 `dev` / `build` / `start` / `test` / `lint` / `check` 六个命令。
2. 索引器与图片接口（R1、R5）：`indexer` 的扫描与增量、后台队列与按需优先，`images` 的缩略图和两级预览图，以及 `/api/progress`、`/api/photos`、`/api/sessions` 和图片接口。测试用 `sharp` 生成的合成 JPG（含一张方向为 8 的）。
3. 相似度与分组（R3）：`grouping` 写成纯函数（排序、会话切分、NCC、60 秒候选、连通分量、跨度切分、相似照片查询），接 `/api/groups` 与 `/api/photos/:id/similar`。测试覆盖阈值边界、非相邻连通、跨时段不进组。
4. 网格界面（R1、R3）：`PhotoGrid` 的会话分段、懒加载缩略图、组封面与角标、展开成员、按标记筛选、切换灵敏度、缩略图大小。
5. 大图预览与系统入口（R1）：`Lightbox` 的预览图到原图按需加载、缩放与平移、键盘导航、组内胶片条、相似照片条、组内保留缩放位置；`opener` 与 `O`、`Shift+O`。
6. 标记（R2）：`marks` 原子写且独立于缓存、`/api/marks`、`useMarks`、网格与大图的角标和计数、快捷键、标记后自动跳下一张。
7. 应用筛选（R4、R6）：`apply` 的预览、复制、移动、导出清单，`/api/apply`，`ApplyDialog`。测试覆盖预览不写盘、复制与移动结果一致、移动可逆、非法目标被拒。
8. 局域网模式（R9）：`--lan` 与 `LanPanel` 的开关、`lan` 按地址增减监听、`auth` 的 6 位口令与 Cookie 登录、输错限速、二维码与地址、按请求来源区分电脑端和手机端权限。测试用本机的局域网 IP 模拟手机来源。
9. 实时同步与手机界面（R9）：`events` 与 `/api/events`、`useEvents` 自动重连、标记带上设备名和时间、响应式布局、触屏手势、手机上的底部按钮栏、手机只用两级预览图、README 写明防火墙提示。
10. 验收与文档：`scripts/acceptance.ts` 对应 AC-4 到 AC-15、AC-17、AC-18、AC-20，`README.md` 写安装、开发与使用方式、家人一起筛、换照片目录、快捷键和两份走查清单（AC-16、AC-19）。
11. 手机上的原图入口（R9，2026-12-05 补的）：`Lightbox` 手机底栏的"原图"按钮，是指向原图的链接，在新标签页打开；README 的手机走查清单加一步。
12. 改名（2026-12-05）：页面上的名字、浏览器标签页的标题、启动时打印的提示、端口被占时的提示、README 的标题、`package.json` 的描述，统一成"照片筛选器"；测试和验收脚本里核对页面的字符串跟着改。

## Result

PR #1（https://github.com/chechem3/photo-culler/pull/1），2026-12-05 合并。验收：AC-1–AC-15、AC-17、AC-18、AC-20 自动检查全过（348 个测试、`npm run check` 15 项、lint/build 通过）；AC-16、AC-19 需求人手工走查通过；AC-21 组件测试加真机确认通过。照片目录前后一个字节未变。
