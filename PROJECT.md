# 7000 HMI 黑匣子分析程序

首版让现场人员沿用现有导出流程，让后方工程师在 Windows 10/11 x64 离线电脑上打开一次故障的完整导出，按现场报告时间或记录事件定位，并用共享时间轴与双游标核对信号的先后、间隔和幅度。

## 状态与接手入口

| 任务 | 范围 | 当前状态 | 依赖 |
| --- | --- | --- | --- |
| 00 总控与工程骨架 | WPF 入口、公共契约、模拟读取和跨模块集成 | 交叉构建和模拟读取通过，Windows 界面验收待执行 | — |
| [01 文件格式与解析器](modules/01/README.md) | 读取一次真实导出并报告诊断 | 等待完整导出、格式说明和现场确认的故障时间 | 00 契约和真实材料 |
| [02 多通道波形与测量](modules/02/README.md) | 通道选择、共享时间轴、缩放、平移和双游标 | 可用两份模拟记录开工 | 00 契约和模拟记录 |
| [03 文件打开与故障定位](modules/03/README.md) | 文件打开、覆盖时段、时间输入和记录事件定位 | 可用预览组件和模拟记录开工 | 00 契约和模拟记录 |
| 04 集成、实测与 Windows 发布 | 注册真实解析器，核对已知故障，交付离线版本 | 已生成现场 ZIP 光纤误码试用 EXE，完整验收待执行 | 01、02、03 及真实基准样本 |

每个接手对话先读本页及对应任务文档。完成后在任务文档的「交接记录」写入改动、集成入口、验证命令与实际结果、尚待验证的事项。00 维护公共契约、模拟基准、工程壳和总进度。公共契约或跨模块接线需要调整时，在任务文档中列出影响，由 00 协调。01–03 各自记录模拟验收结果，04 记录用真实文件和目标 Windows 电脑完成的验收。

日志信息浏览器版已完成本阶段设计。最新日期、两条日志区间、分类规则和复验步骤见 [日志信息设计交接](preview/LOG_INFO_HANDOFF.md)。[故障与报警代码表](7000HMI故障与报警代码表.xlsx) 仅供查阅，按代码维护类型和事件名称。

光纤信息浏览器预览的阶段基线、验收样例与跨模块接入差异见 [光纤信息设计交接](preview/FIBERINFO_HANDOFF.md)。01、02、03 和 04 接入光纤信息时可据此核对。

系统参数浏览器预览的功能基线、现场照片验收和 Windows 接入点见 [系统参数设计交接](preview/SYSTEM_PARAMETERS_HANDOFF.md)。后续系统参数设计调整在原设计聊天中确认。

现场信息总览的默认首页、公共页头、铭牌与 FF/F1 参数联动、电机字段显隐和接手复验见 [现场信息总览设计交接](preview/SITE_OVERVIEW_HANDOFF.md)。后续总览设计调整在原现场信息总览聊天中跟进。

## 黑匣子波形（浏览器版）

先读[黑匣子数据处理交接说明](preview/BBOX_HANDOFF.md)，核对四部分字段映射和复验基准。[示波器](preview/bbox-scope.js) 支持自适应叠加和单画布分组平铺，交互与刻度测试见 [bbox-scope.test.cjs](preview/tests/bbox-scope.test.cjs)。

[解析与波形](preview/bbox.js) 通过模板的 readFieldMembers 接收独立 CSV 或 bboxinfo 目录中的记录。每份记录单独显示，不将行首时间戳作为故障时刻。界面样式在 preview/bbox.css。回归测试见 preview/tests/bbox.test.cjs。现场结果单独存放，不嵌入分发版。

## 图片文字识别

项目统一采用本地 PP-OCRv4 中英文文字检测与识别。主引擎返回文字、坐标和逐字符置信度，字段缺失或不确定时使用 Tesseract 补读。设备铭牌、软件版本、FF 厂家参数、F1 电机参数和用户更改参数均已接入。模型与许可证随离线 HTML 分发。

新增浏览器 OCR 功能时，在 [共用 OCR 模块](preview/local-ocr.js) 的 `readPhotoWithOcr(source, signal, { parse, needsReview, supplement })` 上实现。传入经本模块预处理的 `ImageData`、图片 `Blob` 或产生该对象的 Promise。业务模块用 `parse(lines, pixels)` 按版面解析，用 `needsReview(result)` 标出需要补读的情况，并在 `supplement(primary)` 中调用共用的 `recognizeSupplementalText`。主引擎不可用时，`primary` 为 `undefined`。核对同一字段或同一行后再合并，冲突读数留给用户对照原图确认。新照片入口应传递取消信号，并在重试时保留人工修正。

接入后运行 `node --test preview/tests/*.test.cjs` 和 `python3 preview/build_standalone.py`，再从分发 HTML 的实际图片入口离线导入代表性原图，逐项核对读数。Windows 桌面程序将来增加 OCR 时也沿用上述引擎、补读与现场样例。已有样例及预期读数见 [系统参数验收记录](preview/SYSTEM_PARAMETERS_HANDOFF.md#验收样例与结果)。

## 工程与公共连接点

| 路径 | 职责 |
| --- | --- |
| [7000HmiBlackBox.slnx](7000HmiBlackBox.slnx) | 解决方案。应用为 C# / WPF，构建目标 `win-x64`。 |
| [src/BlackBox.Core](src/BlackBox.Core) | `net10.0` 数据模型、读取及定位接口，可独立于 WPF 使用。 |
| [src/BlackBox.Readers](src/BlackBox.Readers) | `net10.0` 读取器。`Simulation/` 提供模拟 JSON，01 在 `Vendor/` 实现真实格式。 |
| [src/BlackBox.App](src/BlackBox.App) | WPF 应用。`Navigation/` 是 03 的操作区，`Waveforms/` 是 02 的显示区。 |
| [samples](samples) | 可随构建和发布复制的离线模拟记录。 |

- [IRecordingReader](src/BlackBox.Core/IRecordingReader.cs) 的 `ReadAsync(path, cancellationToken)` 接收导出入口路径，返回可用记录和诊断。单文件或目录入口由各读取器定义。成功时返回记录，诊断数组可以为空或包含部分数据缺失等警告。读取无法产生可用记录时，返回空记录和 `Error` 诊断。诊断可带文件名或路径。取消通过 `OperationCanceledException` 向调用方传递。
- [BlackBoxRecording](src/BlackBox.Core/Recording.cs) 包含标题、模拟数据标记、共用时间基准、通道和可选事件。提供已初始化的不可变数组，缺少事件用空数组表示。通道 ID 在同一记录内唯一。采样值使用通道标明的工程单位，无单位时用空字符串。每个非空采样段内的点按时间严格递增，同一通道的段按时间排列且互不重叠，已知缺口用分段表示。没有样点的通道可使用空段数组。事件按时间排序，允许同一时刻多个事件。
- `RecordingTimeline.StartOffset` 和 `EndOffset` 是含端点的记录覆盖范围。所有采样点、事件、定位请求共同使用相对零点的 `TimeSpan`，零点含义由 `OffsetOriginLabel` 描述，例如记录起点或触发点。触发前允许负偏移。设备时钟能与零点建立可靠映射时提供 `AbsoluteOrigin`，绝对时刻等于 `AbsoluteOrigin + offset`。相对时间记录的该字段为空。现场报告时间由 03 单独显示来源，设备时间映射保持原值。
- [IWaveformNavigator](src/BlackBox.Core/IWaveformNavigator.cs) 的 `GoTo(TimeSpan offset)` 接收当前记录覆盖范围内的目标偏移，由 03 在 WPF UI 线程调用。`RecordingOpenPanel.RecordingOpened` 将成功加载的记录送至 `WaveformView.SetRecording(BlackBoxRecording)`。02 保留 `SetRecording` 并实现定位入口，03 通过 `IWaveformNavigator` 提交目标偏移。00 的预览显示最后接收的偏移，供 03 先验收接线。

## 版本管理

本规则适用于本项目所有聊天。仅在用户明确要求更新版本号或 Beta 序号时改号。日常修改、构建和打包均保留当前版本号，不新增版本记录。

每次改号必须在同一任务中完成以下步骤。

1. 更新 [build_standalone.py](preview/build_standalone.py) 中的 `APP_VERSION`，并同步更新项目根目录的 [7000HMI_BlackBox版本迭代表.xlsx](7000HMI_BlackBox版本迭代表.xlsx)。
2. 在「版本迭代」工作表顶部的表头下新增一行，填写实际修改时间、修改人（GitHub 提交账号名）、完整版本号和自上一版以来的修改内容。新记录的「备注」留给用户填写。若该版本已存在，更新原行，保留已有备注，避免重复记录。
3. 依次运行 `python3 preview/build_standalone.py` 和 `python3 preview/package_release.py`。重新打开迭代表，核对最新记录、`APP_VERSION`、页面左上角、浏览器标题和离线包 README.txt 中的版本号完全一致。

## 构建与打开

涉及版本号调整时，按[版本管理](#版本管理)同步更新迭代表并核对分发文件。

修改 HTML 模板 `preview/7000HmiBlackBox.html.in`、脚本或内嵌资源后，从项目根目录运行 `python3 preview/build_standalone.py`。Windows 浏览器测试统一转发 [html/7000HmiBlackBox_win.html](html/7000HmiBlackBox_win.html)。

在 Windows x64 安装 .NET 10 SDK，从项目根目录运行以下 PowerShell 命令。Visual Studio 用户也可打开 [解决方案](7000HmiBlackBox.slnx)，选择 `BlackBox.App` 作为启动项目。 [Microsoft WPF 工程参考](https://learn.microsoft.com/en-us/dotnet/core/project-sdk/msbuild-props-desktop)

```powershell
dotnet build .\7000HmiBlackBox.slnx
dotnet run --project .\src\BlackBox.App\BlackBox.App.csproj
```

需要生成可离线启动的 Windows x64 自包含目录时，执行下面的发布命令。可从发布目录双击 `7000HmiBlackBox.exe`，并保留同目录的依赖和 `samples`。 [Microsoft .NET 发布说明](https://learn.microsoft.com/en-us/dotnet/core/deploying/)

```powershell
dotnet publish .\src\BlackBox.App\BlackBox.App.csproj -c Release -r win-x64 --self-contained true -o .\artifacts\win-x64
```

### 现场 ZIP 光纤误码试用版

通过「打开文件…」选择现场 ZIP。有光纤数据时，事件列表默认显示光纤误码的设备记录时间和涉及单元。选中事件会把相对偏移提交给通道预览。取消勾选「只看光纤误码」可查看同一记录的其他事件。

以下发布命令生成包含运行时和模拟样例的单个 `7000HmiBlackBox.exe`。 [Microsoft 单文件部署说明](https://learn.microsoft.com/en-us/dotnet/core/deploying/single-file/overview)

```powershell
dotnet publish .\src\BlackBox.App\BlackBox.App.csproj -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeAllContentForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=embedded -o .\artifacts\win-x64-single
```

2026-11-29 在 macOS arm64 用 .NET SDK 10.0.404 交叉发布并检查产物为 Windows x64 GUI 单文件。核对包内运行时、应用、读取器及两份模拟样例。使用从发布文件提取的读取器运行 26 项校验，全部通过。目标 Windows 上仍需实测启动、选取 ZIP 和误码列表定位。

## 模拟基准与 00 验收

两份 `.mock.json` 都是自行构造的开发记录，使用 `formatVersion: 1` 和 `recording.isSimulated: true`。偏移使用 .NET `TimeSpan` 的可读字符串，例如 `00:00:05.100`。有绝对时钟的样例显式写入 UTC 偏移。模拟 JSON 仅供开发和验收。

1. 启动应用并点击「打开模拟样例」。预期打开 [fault-with-clock.mock.json](samples/fault-with-clock.mock.json)，显示模拟标记、`2026-01-15 08:30:00 +00:00` 至 `08:30:10 +00:00`、3 个通道和 2 个事件。出口压力为 `bar`，有 13 个样点和 2 个采样段，其余两个通道各有 6 个样点和 1 个采样段。
2. 点击「打开文件…」，选择 [fault-relative-only.mock.json](samples/fault-relative-only.mock.json)。预期显示相对于触发点的 `−2 s` 至 `+3 s`、1 个电机电流通道（`A`）、5 个样点和 1 个事件。
3. 复制模拟文件并把副本改成截断 JSON，打开副本。预期界面显示 `SIM_JSON`，已打开记录的通道预览保留。取消打开对话框后仍显示当前记录。

### 验证记录

- 使用 .NET SDK 10.0.404 在 macOS arm64 交叉构建解决方案，0 个警告、0 个错误。确认生成的程序为 Windows x64 GUI EXE，构建输出包含两份原样复制的模拟记录。
- 通过 `IRecordingReader` 运行 16 项 C# 校验，覆盖两种时间参照、通道及事件数量、尖峰、反馈延迟、缺口、空事件列表，以及缺文件、截断 JSON、不支持的版本、无效采样数据和取消读取，全部通过。
- 在临时目录生成并检查 Windows x64 自包含发布输出，包含 WPF 与 .NET 运行时和两份样例。Windows 实机启动、点击打开和界面显示仍按上面的 00 步骤验收。
