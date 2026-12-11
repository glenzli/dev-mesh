<p align="right"><strong>中文</strong> · <a href="README.en.md">English</a></p>

# Dev Mesh

Dev Mesh 用于多个 Agent 在同一个 Git 工作区内并行工作。Agent 在写入前登记任务和修改范围；
范围重叠时，Dev Mesh 协调等待、交接或隔离处理；提交通过受管 Git 操作串行执行。
状态保存在工作区的 `.dev-mesh/` 中，不依赖远程服务。

![Dev Mesh 协作网络](docs/assets/dev-mesh-banner.png)

插件提供两个技能：

- [`coordinate-shared-workspace`](skills/coordinate-shared-workspace/SKILL.md) — 管理 Run、Claim、
  冲突处理和 Git 提交。
- [`observe-dev-mesh`](skills/observe-dev-mesh/SKILL.md) — 只读采集多个工作区的状态，并启动本地
  Console。

## 安装

Dev Mesh 通过 [Glenzli Marketplace](https://github.com/glenzli/marketplace) 发布：

```bash
codex plugin marketplace add glenzli/marketplace --ref main
codex plugin add dev-mesh@glenzli-marketplace
```

marketplace 只需登记一次。安装或更新插件后，请在新任务中使用新版本。

## 平台支持

Windows 和 macOS 均使用 Python 3.11+ 与 Git，支持 Run、Claim、Work Result、受管 Git 提交、
短事务、Observer 采集和 Web Console。Windows 使用原生排他文件句柄，macOS 使用 `flock`；
Git 子进程继承对应的保护，即使发起进程退出，也不会提前放开仍在执行的 Git 操作。

Windows 使用 `python`（或 `py -3`）；下文 `python3` 和 `\` 续行示例适用于 Bash，PowerShell
中请将命令写成一行。记录 id 避免冒号、`CON`／`NUL`／`COM1` 等保留名称，以及仅大小写不同的
名称；语义资源名作为 JSON 值保存，仍可使用冒号。

Windows 下可以直接启动 Console，例如：

```powershell
python skills/observe-dev-mesh/scripts/console.py --db "$env:LOCALAPPDATA/DevMesh/observer.sqlite3" --root "D:/Lab" --host 127.0.0.1 --port 8765
```

Console 在 Windows 自动关闭仅支持 macOS/Linux 的 Unix Infra Discovery 发布，HTTP 界面与采集
照常运行；启动结果会注明原因。macOS 保留 Unix 服务发现和 LaunchAgent，Windows 后台自启动
不由现有安装脚本管理。

## 工作模型

- **Run** — 一个 Agent 任务在当前工作区中的执行身份。
- **Claim** — 该 Run 计划修改的路径和语义范围。
- **Work Result** — 工作实际产生修改时记录完成结果，并释放对应 Claim。
- **Contention** — 不同 Run 的 Claim 发生重叠，需要等待或明确处理。

普通修改的路径如下：

```text
检查 -> 加入 Run -> 创建或复用 Claim -> 编辑 -> 验证
     -> 完成 Claim，或通过 Claim 受管提交 -> 离开 Run
```

没有跨 Run 重叠时，流程只包含一个 Run 和一个 Claim。发生重叠时，后到的 Claim 可以等待；
交接、独占或短命分支只在需要时使用。具体命令和恢复流程由
[`coordinate-shared-workspace`](skills/coordinate-shared-workspace/SKILL.md) 说明。

Dev Mesh 可以记录已经完成的任务间通信，但不负责发送消息或唤醒任务。联系其他任务仍需
使用宿主环境提供的任务控制能力，成功后用 `record-message` 留痕；原有 `send` 命令继续兼容。
默认状态输出包含待接受的脏基线和有界冲突原因，区分文件重叠与语义依赖。

## Console

Observer 将工作区状态采集到外部 SQLite catalog，并提供只监听 loopback 的 Web Console：

```bash
python3 skills/observe-dev-mesh/scripts/console.py \
  --db /absolute/path/observer.sqlite3 \
  --root /absolute/project-parent \
  --host 127.0.0.1 --port 8765
```

Console 在首屏显示上次采集时间，可按项目和 6 小时至 30 天的观察窗口筛选。中文、English
和主题切换在窄屏上也可直接使用。发生争用时，工作台列出参与 Run、声明范围和争用请求路径，
下方仍可查看当前 Run 和 Claim。

“协作历程”默认展开，可回看已记录的通知、交接、依赖、争用与恢复。跨项目关系保留最近记录
时间和结束状态，项目内泳道按项目区分参与者。节点标注的时间用于核对先后和间隔，查询结果
截断时会给出提示。原始事件可按需展开核对。

Observer 每个 UTC 日检查一次归档条件，将已结束至少 30 天的 Run 的普通事件无损压缩进本地目录库。
“历史归档”支持按月浏览、按完整事件 ID 查询和预览待归档事件。原始工作区和事件文件保持只读。

下图使用虚拟工作区演示争用工作台和协作历程。

![Dev Mesh Console 协作工作台](docs/assets/console-contention-workbench.png)

macOS 上可安装仓库自带的 LaunchAgent：

```bash
python3 scripts/install_console_service.py install
python3 scripts/install_console_service.py status
```

Console 默认每 10 分钟检查一次自己的 Infra Discovery 发布。清单有效时不会重写；缺失或
损坏时才原子恢复同一 generation 和 endpoint。检查也会清理至少 24 小时、未被注册引用且
确认无人监听的旧 Dev Mesh socket。安装时可用 `--discovery-maintenance-interval` 调整秒数，
设为 `0` 可关闭自动检查。

## 协议与状态

- 当前写入合同为 `dev-mesh.coordination@20260823.1`。
- 可选的跨项目关系合同为
  `dev-mesh.cross-project-collaboration@20260823.1`。
- 命令别名、紧凑提示和从已绑定记录读取参数的简短关闭命令沿用上述合同，无需升级工作区协议。
- 权限以 `.dev-mesh/coord/20260823.1/` 下的当前状态为准；Events、Observer 和 Console 只用于
  诊断。
- Observer 可以读取 `20260814.1` 和 `20260823.1` 来源，未知版本会报告为兼容性问题。
- 从旧协议切换时不迁移旧权限状态。退役步骤见 [`docs/CUTOVER.md`](docs/CUTOVER.md)。

协议保证和状态布局见 [`DESIGN.md`](DESIGN.md)、[`contracts/`](contracts/) 和
[`schemas/`](schemas/)。

## 开发与发布

维护者从干净的源码提交构建插件包，再同步到 marketplace 工作树：

```bash
python3 scripts/plugin_dist.py build
python3 scripts/plugin_dist.py sync \
  --package dist/dev-mesh --marketplace-root ../marketplace --replace
```

`sync` 不会提交或推送仓库。发布版本使用普通的 `MAJOR.MINOR.PATCH`；源码提交记录在
release metadata 的 `source_revision` 中。安装后应核对运行时与技能文件和已验证包的内容，
不能仅凭相同的 manifest 版本判断源码修复已经生效。

安装包只包含 manifest、运行时、技能、assets、当前 schemas 和 contracts。测试、历史状态和
缓存不会进入安装包。插件图标位于 [`assets/dev-mesh.png`](assets/dev-mesh.png)，原始图稿保留在
[`docs/assets/dev-mesh-icon-original.png`](docs/assets/dev-mesh-icon-original.png)。

## 仓库导航

- [`runtime/dev_mesh_coord/`](runtime/dev_mesh_coord/) — 协调状态与命令实现。
- [`runtime/dev_mesh_observer/`](runtime/dev_mesh_observer/) — 只读采集和 catalog。
- [`runtime/dev_mesh_console/`](runtime/dev_mesh_console/) — 本地 API 和 Web Console。
- [`runtime/tests/`](runtime/tests/) — 协议、并发、恢复、Observer 和 Console 测试。
- [`skills/`](skills/) — Agent 使用的入口和操作说明。
- [`contracts/`](contracts/) 与 [`schemas/`](schemas/) — 公共协议和数据结构。

## 验证

协议或跨边界修改使用完整验证：

```bash
PYTHONPATH=runtime python3 -m unittest discover -s runtime/tests -v
PYTHONPATH=runtime python3 -m compileall -q \
  runtime/dev_mesh_coord runtime/dev_mesh_observer runtime/dev_mesh_console runtime/tests
python3 skills/coordinate-shared-workspace/scripts/coord.py --help
python3 skills/observe-dev-mesh/scripts/console.py --help
```

文档和展示修改只需运行与改动相关的检查。

CI 在 Windows、macOS、Linux 上分别验证 Python 3.11 和 3.13；Unix 传输专属测试仅在支持的
平台运行，进程退出后的锁保护使用跨平台测试覆盖。
