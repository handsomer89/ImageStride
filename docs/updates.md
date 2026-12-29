# 应用更新与离线签名

[工程构建](development.md) · [协议与安装目录保护](agreement.md) · [GitHub 正式发行页](https://github.com/handsomer89/ImageStride/releases)（联网）

## 用户如何升级

1. **Windows 1.0.0 需要先手动升级一次。** 从正式发行页选择与当前使用方式一致的 Windows x64 包。先核对来源和 SHA-256，等待导入、导出、生成和模型任务结束，保存并退出。安装版使用原安装目录。免安装版解压到新目录，保留完整文件结构。不要将照片、项目、模型或独立生成引擎放在程序目录里。
2. 支持自动检查的版本默认在启动时联网查询 GitHub 正式版。可在「设置 → 更新」取消勾选「自动检查更新」。之前已明确关闭的选择会保留，仍可随时点「检查更新」手动查询。只有找到较新正式版本才显示设置按钮右上角的主题色圆点。检查会读取发行说明，下载和安装都需要单独操作。应用无法核验发行包时请阅读提示，勿运行来源不明的文件。
3. **Windows 安装版和免安装版都在设置里下载、确认更新并重启。** 请先完成编辑，等待所有任务结束。程序会先保存项目，再请你确认。取消确认会留在当前项目。确认后，安装版会在原位置升级并重新启动。若 Windows 提示未知发布者，请先核对来源。条款变更时，启动新版需要重新确认。
4. **Windows 免安装版**下载 ZIP 到系统下载目录下独立的 `ImageStride-…` 子目录。确认更新后，程序检查目录和文件，退出旧版，在原路径启用新版并启动。旧版完整保留在旁边的 `ImageStride-backup-…/previous`。如果目录混有其他文件、不可写、空间不足或无法安全替换，应用会保留已校验的 ZIP，可用定位按钮查看。手动更新时请等待任务结束并正常退出旧版，将 ZIP 完整解压到新的空目录，再启动其中的 `ImageStride.exe`。不要用安装器替换免安装程序。
5. GitHub 无法连接、限流或传输中断时可稍后重试。取消或失败会尝试清理本次未完成的下载。完整下载不会在下次启动时自动执行。若签名、包名、长度或摘要异常，请停止安装并等待作者查证。检查失败不会凭旧结果报告新版本。

Windows 安装器会先校验已登记的旧程序内容，旧卸载器结束后才安装到 `app`，快捷方式和卸载信息一起更新。再次覆盖安装只替换 `app`。不要把个人文件放在 `app` 中。保留旧版安装包及用户资料备份以便回退。

免安装 ZIP 为兼容 1.1.0 保留平铺格式。首次启动时，程序确认目录符合完整清单后退出，在同卷将程序放入 `app` 再启动。无法整理时继续使用原目录或保留备份。此后从 `app/ImageStride.exe` 启动。显式传入 `--user-data-dir` 的隔离实例保留平铺目录，避免重启后改用默认资料。后续更新仅切换 `app`，失败时还原原程序。同级模型、引擎和缓存不进入更新清单。

同一系统上的新版继续使用本机用户资料。更新服务保留视觉模型、生成运行时、照片及项目库。确认新版本和个人资料可用后再自行处理旧版备份。请保留重要资料的独立备份。

**应用更新不会下载模型。** Windows 静默安装、升级及检测到已有安装的重装跳过模型页，清除安装目录中的旧选择记录，不删除用户资料中的模型。首次交互安装时须主动选择「轻量模型」「精细模型」或「暂不下载」。选了模型后，首次打开软件仍需先接受协议，核对清单后点「下载所选模型」才会开始下载。旧版安装器的模型列表也需确认。详见[首次下载与跳过](agreement.md#首次下载与跳过)。各平台均可稍后在「设置 → 常用模型」选择档位并下载，或从「设置 → 高级设置 → 模型与算法」自选和导入。

### Linux x64 和 macOS ARM64 手动更新

应用只在你请求后下载到系统下载目录下独立的 `ImageStride-…` 子目录。点定位按钮时会复核文件。更新服务不会打开、挂载、安装、运行文件或退出应用。升级前先等任务结束，保存项目并退出，备份旧版程序和用户资料。

- **Linux x64** 点「显示已校验的 AppImage」。保留旧版，把新版 AppImage 放在单独的位置。下载的文件默认没有执行权限。在文件属性中只给自己的账号添加执行权限，之后手动启动。遇到运行环境问题时先检查发行版的 AppImage 支持，不要用管理员权限强行启动。
- **macOS ARM64** 点「在访达中显示已校验的 DMG」。备份旧版应用后，手动打开 DMG，把其中的应用复制到「应用程序」，推出映像再启动。遇到隔离属性错误或 Gatekeeper 拦截时停止操作，核查受信来源和开发者签名。不要移除隔离属性、关闭系统保护或强行打开。
- **回退** 如新版无法正常使用，先退出，另存新版产生的数据，再用保留的旧 AppImage 或备份的旧版应用启动。若旧版不能读取新版的项目或本机数据库，在程序退出时单独保留当前资料，再恢复升级前的用户资料备份。不要合并覆盖数据库。应用内版本检查拒绝降级。

## 联网与校验边界

- [更新源](../desktop/update-source.cjs)使用主进程的 HTTPS GET 请求，读取 `api.github.com/repos/handsomer89/ImageStride/releases/latest` 及本仓库 `github.com` 下的发行资产，允许资产重定向一次到 `release-assets.githubusercontent.com` 或 `objects.githubusercontent.com`。不需要 GitHub 登录、令牌或新服务。GitHub 能看到连接信息和所请求的版本、文件。应用不发送照片、项目、账号或设备清单。共享库、模型下载的来源偏好保持独立。
- 只接受正式发行标签 `v主版本.次版本.修订号`，按数字逐段比较，各段为 0 至 65535。拒绝预发布、草稿、非预期地址和包名，已安装同版或更高版本时不提供升级。
- [打包配置](../electron-builder.cjs)将作者提供的 Ed25519 公钥写入 `app.asar` 内的 `package.json`。不从更新源获取信任密钥。未配置公钥、源码版、面向所有用户的安装、平台不匹配或包类型不明确时，只提示并提供官方发行页。已配公钥的正式包遇到缺失或无效签名会拒绝更新。
- [NSIS 安装](../desktop/installer/models.nsh)将当前用户的实际安装目录写入 `resources/ImageStride-edition`，运行时还要核对卸载程序。直接从 `win-unpacked` 制作的 ZIP 保留 `portable` 标记。安装目录保护清单会包含此文件。安装器保留简体中文默认值和现有语言选择方式。模型页、目录提示、许可控件、完成页和保护错误跟随 NSIS 当前语言显示简体中文或英文，应用内语言设置不会改动安装器语言。用户协议和许可正文保留原文。
- [签名清单](../desktop/update-manifest.cjs)采用 UTF-8 JSON，格式为 `ImageStrideUpdate/1`。每个平台有独立的清单，固定版本、操作系统、架构、更新说明和各包的类型、文件名、字节数、SHA-256。每份清单均使用构建时配置的同一 Ed25519 公钥验证。Windows 保留原清单名及恰好两项的 v1 结构，旧客户端不需要解析新增的清单。说明为非空纯文本，最多 12000 个 UTF-16 代码单元，清单不超过 64 KiB，每个包不超过 2 GiB。签名为独立的 64 字节 Ed25519 原始签名，覆盖清单全部原始字节。签名后不要转换编码或换行。
- [更新服务](../desktop/updates.cjs)核对正式包、当前系统、进程架构和包类型。Linux 与 macOS 的类型来自打包元数据 `imageStrideUpdateKind`。检查限时 30 秒。下载时按清单逐块计数和计算摘要，连续 45 秒无数据或总计超过一小时会失败。校验成功后才将临时文件改为目标文件名。启动安装器、替换免安装版或定位文件前再次验证签名、目标、版本和磁盘文件。Linux 和 macOS 拒绝安装请求。macOS 使用系统 `/usr/bin/xattr` 为临时 DMG 添加 `com.apple.quarantine` 下载隔离属性，写入后和定位前都要验证。隔离属性不受支持时停止交付，选择支持该属性的本地下载目录后重试。
- [安装版](../desktop/update-setup.cjs)仅在用户明确同意更新并重启后，使用 electron-builder 26.18.0 的 NSIS 参数 `/S --updated --force-run /currentuser` 在原位置升级。等待旧进程退出，不强制结束，不请求删除用户数据。安装程序下载在系统临时目录的独立子目录中。
- [免安装版](../desktop/update-portable.cjs)使用构建时放入 ZIP 的 `resources/ImageStride-inventory.json`，检查原目录和新包的版本、目录、文件名、长度和逐文件 SHA-256。旧文件名也必须在新清单中，因此移除文件的新版可能需要手动迁移。解压只在新建的同盘临时目录中独占创建普通文件，拒绝路径穿越、链接、设备名及重复项。旧版应单独放在可写目录，避开盘符根目录、用户资料目录和网络路径。需为 ZIP、新版和临时助手预留空间。临时程序位于系统临时目录的 `ImageStride-helper-…` 文件夹，可在升级完成后随系统临时文件一起清理。
- [独立助手](../desktop/update-portable-helper.cjs)来自当前程序，使用已校验的新包运行文件在系统临时目录中以 Electron 的 Node 模式运行。确认握手后等待旧进程退出，重新核验两个目录，再将旧目录改名为备份并移入新版。切换失败或检测到启动失败时尝试复原旧目录，保留两份文件。如果遇到断电、锁定或权限变化而无法自动恢复，请先保留 `ImageStride-backup-…`，检查其中的 `previous`、`next` 和可能存在的 `UPDATE-FAILED.txt`。不要将同名文件合并覆盖。启动检测只覆盖进程无法创建或前四秒异常退出，不能判断后续长期运行状态。
- **清单签名只验证更新来源和完整性。** GitHub 同站提供的 SHA-256 可检查下载损坏，单凭哈希不能确认作者身份。Ed25519 清单签名不能代替 Windows Authenticode、Apple Developer ID 签名或公证，也不会消除系统安全提示。首个带公钥的版本仍需用户通过可信渠道获取。该机制依赖本机应用、操作系统及作者私钥安全。

## 作者首次配置

使用 Node.js 24。以下步骤仅生成、签名和验证本地文件，不创建标签、不上传、不发布。生产密钥由作者在可信离线设备上生成。示例盘符请替换为自己的位置。

在离线机复制并核查同一版的 `package.json`、`scripts/sign-release.cjs` 和 `desktop/update-manifest.cjs`，保持目录结构。签名工具只用 Node.js 内置模块。确保父目录已存在，密钥目录必须是仓库外的新目录。直接在终端执行，按提示输入长随机密码并确认，输入不会回显。

```powershell
node scripts/sign-release.cjs generate E:\ImageStride-signing\keys
```

将 `ImageStride-update-private.pem` 留在受控离线设备中。它使用密码加密的 PKCS#8 格式。限制 Windows 目录访问权限，在加密介质另存备份，密码与私钥分开保管。不要将私钥或密码放入仓库、构建机、环境变量、命令参数、日志或发行资产。仅将 `ImageStride-update-public.pem` 拷贝到构建机，通过可信渠道核对公钥指纹。后续版本继续使用相同密钥。丢失或疑似泄露时停止签发，需要通过独立可信渠道分发带新公钥的版本。

## 每次构建与发布前核对

1. 各目标使用同一份已核查的源码和三段版本号。在对应系统与架构的构建机按[工程约定](development.md)准备依赖并测试，将 `IMAGESTRIDE_UPDATE_PUBLIC_KEY` 设置为同一份受信公钥的绝对路径，再构建对应的发行包。以 Windows PowerShell 为例。

```powershell
$env:IMAGESTRIDE_UPDATE_PUBLIC_KEY = 'D:\ImageStride-public\ImageStride-update-public.pem'
npm run dist:win
```

Linux x64 在本机设置公钥后运行 `npm run dist:linux`，macOS ARM64 在本机运行 `npm run dist:mac`。两者都只生成本地文件。

2. [Windows 打包脚本](../scripts/distribute.cjs)检查实际打包元数据中的公钥和 ZIP 标记。[Linux 与 macOS 工具](../scripts/update-assets.cjs)从打包的 `app.asar` 核查版本、包类型和公钥。独立调用格式为 `node scripts/update-assets.cjs <linux-x64|mac-arm64> <app.asar 路径>`。未配置公钥仍可打包，输出的公钥副本为空，签名工具不会接受。确认本机输出目录 `release/<版本号>/` 干净，并按[构建验收](development.md)检查成品。系统签名、公证和打包均要在计算最终摘要之前完成。

| 签名目标 | 清单中的系统、架构与包类型 | 发行包 | 摘要文件 |
| --- | --- | --- | --- |
| `win-x64`（默认） | `win32`、`x64`、`setup` 和 `portable` | `ImageStride-<版本号>-win-x64-setup.exe` 和 `ImageStride-<版本号>-win-x64-portable.zip` | `SHA256SUMS.txt` |
| `linux-x64` | `linux`、`x64`、`appimage` | `ImageStride-<版本号>-linux-x64.AppImage` | `SHA256SUMS-linux-x64.txt` |
| `mac-arm64` | `darwin`、`arm64`、`dmg` | `ImageStride-<版本号>-mac-arm64.dmg` | `SHA256SUMS-mac-arm64.txt` |

3. 将对应的发行包、摘要文件及下表中的构建公钥副本复制到离线机的待签目录，例如 `E:\pending`。各平台的文件名不同，可放在同一目录。独立核对构建来源、成品、摘要和公钥，准备 UTF-8 纯文本发行说明。使用与构建版本一致的源码和本地私钥逐个签名。只运行本次准备发布的目标。脚本拒绝覆盖旧清单和签名。

```powershell
node scripts/sign-release.cjs sign E:\ImageStride-signing\keys E:\notes.txt E:\pending
node scripts/sign-release.cjs sign E:\ImageStride-signing\keys E:\notes.txt E:\pending --target linux-x64
node scripts/sign-release.cjs sign E:\ImageStride-signing\keys E:\notes.txt E:\pending --target mac-arm64
```

| 目标 | 离线核对用的公钥副本 | 签名清单及独立签名 |
| --- | --- | --- |
| Windows | `ImageStride-update-public.pem` | `ImageStride-update.json` 和 `ImageStride-update.json.sig` |
| Linux | `ImageStride-update-public-linux-x64.pem` | `ImageStride-update-linux-x64.json` 和 `ImageStride-update-linux-x64.json.sig` |
| macOS | `ImageStride-update-public-mac-arm64.pem` | `ImageStride-update-mac-arm64.json` 和 `ImageStride-update-mac-arm64.json.sig` |

4. 将对应清单和签名的原始文件带回构建机的 `release/<版本号>/`，用独立保管的公钥核对所有最终文件。验证命令在公钥路径后可指定其他待验目录。目标参数放在最后。

```powershell
node scripts/sign-release.cjs verify $env:IMAGESTRIDE_UPDATE_PUBLIC_KEY
node scripts/sign-release.cjs verify $env:IMAGESTRIDE_UPDATE_PUBLIC_KEY --target linux-x64
node scripts/sign-release.cjs verify $env:IMAGESTRIDE_UPDATE_PUBLIC_KEY --target mac-arm64
```

5. 获得正式发布授权后才在原项目的 GitHub Releases 发布 `v<版本号>`，使用相同的发行说明。每个目标上传对应的发行包、摘要文件、清单和签名。不要上传密钥、公钥副本或本地辅助文件。确认每个资产可用后再标记为最新正式版。首个启用签名的版本需要手动安装。

## 可重复验证

```powershell
node --experimental-strip-types --test tests/unit/updates.test.ts tests/unit/update-bridge.test.ts tests/unit/update-portable.test.ts
npm run build:editor
npm run test:updates
```

更新测试使用随机临时密钥、模拟 GitHub 响应、临时文件和替身启动器。AppImage 与 DMG 的桌面用例模拟目标系统与隔离属性，不访问真实发布服务、不执行安装。

运行 `node tests/desktop/installer.mjs --compile-only` 可以隔离编译中英文模型页、协议和完成页、目录保护及卸载分支。首次可能联网获取 electron-builder 锁定的 NSIS 工具。该命令不会运行生成的向导。Windows 上另运行 `node tests/desktop/installer.mjs <makensis.exe 路径>`，核对中英文控件、无默认选择、两档文件数与总下载量、暂不下载、静默安装和升级不保留旧选择、协议勾选及目录保护。两种检查都不执行真实安装。

正式发布前仍需用两套隔离的 Windows x64 测试环境检查安装版和免安装版原位升级、异常回滚与 ZIP 手动迁移，覆盖用户取消、任务未完成、保存失败、自选目录、目录保护、重新启动以及原片、用户库、AI 模型和生成引擎的保留。勿用真实用户资料测试回退或故障。

还需在原生 Linux x64 与 macOS ARM64 分别从正式包结构验证可信下载、取消、定位、拒绝执行、手动备份及回退。Linux 检查新文件默认没有执行权限。macOS 使用支持扩展属性的本地卷，检查下载隔离属性随改名保留、系统保护正常工作，另测属性写入失败不会交付 DMG。
