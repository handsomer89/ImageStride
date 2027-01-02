window.ImageStrideHelp.push(
  {
    id: 'presets',
    group: '预设与同步',
    title: '预设的应用、明细和收藏',
    html: `
      <p>按 <kbd>Shift+S</kbd> 或点工具栏的书签图标打开预设。「全部」包含基础款、导入的配方和自己保存的预设。「收藏」只看点过爱心的款式。「历史」找回最近使用的 20 款。</p>
      <h3>七款基础预设怎么选</h3>
      <table>
        <thead><tr><th>预设</th><th>适用场景和检查重点</th></tr></thead>
        <tbody>
          <tr><td>合照自然精修</td><td>合影或阴影偏重的人像。光色、皮肤、发丝、衣物和补光共同调整，保留脸型与身形。放大检查小脸和衣领。</td></tr>
          <tr><td>轻修留纹</td><td>近景人像。轻调肤色和明暗，重点看眼下、鼻翼和皮肤细纹。</td></tr>
          <tr><td>人像精修</td><td>需要更明显的柔肤、提亮与少量锐化。若皮肤太平，先降强度。</td></tr>
          <tr><td>晨雾白纱</td><td>浅色礼服或窗边逆光。压高光、提暗部并调曲线，留意白衣褶皱。</td></tr>
          <tr><td>落日余温</td><td>傍晚或偏冷的画面。加暖、增加反差和少量颗粒，避免肤色过橙。</td></tr>
          <tr><td>奶油柔光</td><td>浅色背景和柔光人像。提亮并降低反差，检查深色衣服是否发灰。</td></tr>
          <tr><td>经典黑白</td><td>明暗结构清楚的画面。去色并改变反差、颗粒和锐度，检查暗部细节。</td></tr>
        </tbody>
      </table>
      <h3>预览、勾选与应用</h3>
      <ol>
        <li>先单选一张样片。用上下方向键浏览，Home、End 到首尾。前后示例图只供参考。点名称或在名称上按回车，按 100% 强度套用。处理时按 Esc 可取消待完成的应用。</li>
        <li>只想要部分效果，点行尾清单图标打开「明细」。先清空，再勾选如「皮肤调整」「衣物」，点「应用勾选效果」。未勾选的组保持原样。也可把选择和强度另存为一款。</li>
        <li>核对「所需模型」和处理提示。若网络模型缺失，部分步骤可能改用经典算法或跳过。定位不可靠的身体部位会跳过。可先<a href="#models">补装模型</a>，再对同一张图检查效果。</li>
        <li>多选时先看面板顶部「已选」张数。点击名称将处理整批，并保留各张手调。想保持多选只试当前照片，点「明细 → 仅应用当前」。用「全选可见」「只选本张」切换范围。</li>
      </ol>
      <h3>调整强度和还原</h3>
      <p>单款强度范围为 1%–100%。改数值或按回车后，还要点「应用强度」。同一款从 100% 调为 60% 再改 40%，程序会从套用前的编辑重新计算 40% 效果。换款重新按 100% 套用，切图或关面板会放弃未提交的强度。</p>
      <p>按住空格对照原图。「无效果」可让仍可恢复的照片回到套用前，保留当时已有的调整和图层。若已继续手调或此项不可用，按 <kbd>Ctrl+Z</kbd> 逐步撤销。批量应用后，每张照片都可以独立撤销。</p>
      <h3>分类、关键词和管理</h3>
      <ul>
        <li>点放大镜输入名称、分类、类型、效果或关键词。多个词共同匹配，例如「降噪 衣物」。可按添加顺序、名称、最近使用或收藏优先排序，用「批量移动」整理筛选结果。</li>
        <li>右键预设，或聚焦名称后按 F2，打开「管理预设」修改名称、移动、另存副本或删除。删除后已应用的效果保留。基础款重启后不会自动补回，需要时从<a href="#hub">共享库</a>按名称找回。</li>
        <li>「关键词」可输入 <code>#初夏 #外拍 Film</code>，回车确认最后一个词。可用空白、逗号、顿号、分号或 # 分隔。「添加建议」按分类等信息补词，点击已有词可移除。每款最多 12 个，每个最多 16 个字符。英文忽略大小写。</li>
        <li>在「导入」窗口用新建分类按钮整理，最多 64 个分类。删除分类后，其中的配方转到「未分类」。分类可以随预设包带走，收藏和使用历史留在本机。</li>
      </ul>`,
  },

  {
    id: 'preset-files',
    group: '预设与同步',
    title: '保存、导入与分享预设',
    html: `
      <h3>把当前修法存下来</h3>
      <ol>
        <li>点预设栏「导出 → 保存当前效果为预设」，也可点参数面板底部「保存预设」。输入名称，最多 20 个字符。同名会预告新名称，已有预设保留。</li>
        <li>「仅看已调」精简列表，「整套已调」重新勾选可复用的已调项目。「清空」适合只保存一两组。「全选」会包括可用的裁剪比例和零值项。勾选值为 0 的参数，会让对应目标参数归零。</li>
        <li>有单人调整时，核对「人像参数来源」。「共用参数」取所有人的共同设置。选头像则提取此人的有效数值，包括明确调回 0 的覆盖值。下次套用时作为共用参数生效。只给同一人传递参数时请用<a href="#matching">跨照片人物匹配</a>。</li>
        <li>检查「已包含」和「只留在本张」，点「保存」。手动液化、点修、具体裁剪位置、手绘修正、冻结区、人物身份、自定义背景图片及创意图层留在原项目。</li>
      </ol>
      <h3>选择传递方式</h3>
      <table>
        <thead><tr><th>格式或入口</th><th>用途</th></tr></thead>
        <tbody>
          <tr><td>.islook</td><td>预设栏「导出 → 导出预设」写出一款原生配方。需要保留调整后的强度时先在明细另存。</td></tr>
          <tr><td>.ispack</td><td>用「导出预设包」勾选多款，一次传递整组及各自分类，适合离线迁移。</td></tr>
          <tr><td>.xmp</td><td>「导出 → 导出调色」可查看能写出的调色项和将跳过的内容。适合交换部分通用参数。</td></tr>
          <tr><td>共享口令</td><td>「导出 → 复制共享口令」指向已收录条目的指定版本。本机另存的强度和示例图不会随原口令传递。私人配方可直接发原生文件。</td></tr>
          <tr><td>分享到共享库</td><td>提供公开申请收录的入口。先导出并检查文件，再按仓库说明自行提交。普通保存和导出只在本机写文件。</td></tr>
        </tbody>
      </table>
      <h3>导出前检查预览和关键词</h3>
      <p>「保留预览」复用已有图片。「当前照片」取当前构图的原图与编辑后画面，后者包含可见图层。「本地图片」要选两张相同宽高比、构图一致的 JPG、PNG 或 WebP，每张不超过 32 MiB。</p>
      <p>「整张」保留完整构图。「截取局部」用同一个选框裁两张说明图，拖分隔线检查前后差异。这个选框只影响示例，不会改变照片或<a href="#combos">预设的裁剪比例</a>。新制预览长边最多 640 像素，优先使用 WebP。无有效配图时，校验通过的参数仍可用。</p>
      <aside class="warning">分享前检查人脸、文字、水印和项目名。可选「不带预览」，导出包时可取消「包含预览图」。在「逐项设置关键词和预览图」检查自动建议的词，导出窗口里的改动只影响本次文件。</aside>
      <h3>导入文件与版本</h3>
      <p>在「预设 → 导入 → 从文件导入」混选 UTF-8 文件。单次最多 64 份，单个 XMP 或 ISLOOK 上限 1 MiB。单个预设包和整批输入均不得超过 8 MiB、128 款。重名自动编号。指定分类后，单款 ISLOOK 和 XMP 归入该分类，包内条目保留各自分类。</p>
      <p>当前接收 ISLOOK、ISPACK v2。旧版 v1 文件或 <code>IS1.</code> 口令无法直接使用。包的摘要校验失败或某项参数无效时会拒绝整包，同批其他有效文件仍可导入。请从可信来源重新取得完整文件。</p>
      <h3>XMP 的转换边界</h3>
      <p>曝光、对比度、高光阴影、黑白色阶、相对色温与色调、饱和度、曲线、八色 HSL、部分锐化降噪、颜色分级和原色校准可做近似转换。绝对色温按 5500 K 中性参考估算，曝光仅传 EV 值。请查看「转换说明」，重点复查肤色和亮部。</p>
      <p>相机配置、镜头校正、蒙版、裁剪、3D LUT、局部修饰、人像和 AI 步骤、灯光、景深、超清等无法完整传递。要复用 ImageStride 的多组效果，请优先用原生文件。</p>`,
  },
  {
    id: 'combos',
    group: '预设与同步',
    title: '组合预设与裁剪比例',
    html: `
      <p>想用「晨雾白纱」的影调，配上「轻修留纹」的肤质，可以将两侧分开选择、分别调强度。</p>
      <h3>搭配色彩和人像</h3>
      <ol>
        <li>打开预设，先点「组合」。点「色彩」侧，再选「晨雾白纱」。点「人像」侧，再选「轻修留纹」。在组合状态点预设名只填入对应位置。全效果款只替换当前高亮的一侧。</li>
        <li>两侧可分别调整强度。降到 0 会跳过这一侧，× 清空选择。想保留自然肤质，可从色彩 80%、人像 40% 开始，再检查白衣、暗部和面部细纹。</li>
        <li>点「应用组合」在一张上检查，多选时看「应用组合到 N 张」的数量。需要长期使用时点「保存组合」。</li>
      </ol>
      <table>
        <thead><tr><th>侧别</th><th>跟随这一侧的内容</th></tr></thead>
        <tbody>
          <tr><td>色彩</td><td>基础和后调色、背景、灯光、景深、超清、整组智能选区等。头发和身体皮肤的智能选区也跟随色彩侧。</td></tr>
          <tr><td>人像</td><td>柔肤、五官、身形、祛瑕、匀肤、衣物以及液化背景修复。衣物处理强度随这一侧变化，浅色与深色等处理范围、保护开关保持原配置。</td></tr>
        </tbody>
      </table>
      <h3>跨图传递构图比例</h3>
      <p>「裁剪比例」默认关闭。先<a href="#crop">应用裁剪</a>再保存预设，或取当前的原始画幅比例。组合时单独勾选，优先使用色彩预设所带比例，缺少时取当前照片。查看旁边列出的比例、方向和来源。</p>
      <p>例如 4∶5 竖图会传递宽高比 0.8。新图按自己的画面中心取景，有选框时尽量保留原中心和面积，必要时向内移动或缩小。不会复制原框坐标、旋转和镜像。多选时默认保护手动裁剪，套用后仍需检查人物头顶与脚边。</p>
      <aside>不想改图库构图，可以只在<a href="#export">导出窗口</a>选带比例的修图预设，确认显示的最终尺寸后另存。</aside>`,
  },

  {
    id: 'hub',
    group: '预设与同步',
    title: '共享库、口令、换源与排行',
    html: `
      <p>本机预设可离线使用。从「预设 → 导入」打开共享库。首次取得目录、预览和配方需要联网。</p>
      <h3>搜索和下载</h3>
      <ol>
        <li>核对当前来源。默认目录每页最多 24 条，滚动到底部继续加载。可按名称、作者、分类、标签查找。输入「婚礼 降噪」会同时匹配两个词。初次筛选可能需要先读取一份不含图片和配方的文字检索表。</li>
        <li>选中条目后查看示例。预设前后图可以拖动分界线对照。「无预览图」时，仍可查看配方说明。</li>
        <li>点「下载到本地」才读取配方。导入只加入本机列表。点预设名才应用。离线时可在窗口右上角用「从文件导入」。</li>
      </ol>
      <h3>预设与模型口令</h3>
      <table>
        <thead><tr><th>示例</th><th>粘贴位置与作用</th></tr></thead>
        <tbody>
          <tr><td><code>IS2.P.group-portrait.1</code></td><td>「预设 → 导入」查找「合照自然精修」第 1 版。也可展开预设栏，在输入框外按 Ctrl+V 直接预览。</td></tr>
          <tr><td><code>IS2.M.biref.1</code></td><td>在「设置 → 高级设置 → 模型与算法 → 模型下载」点「模型共享库」查找模型，点「前往模型管理」确认依赖与大小。实际权重来源和校验由程序管理。</td></tr>
        </tbody>
      </table>
      <p>口令指定资源类型、条目和版本。原版口令不包含本机改动。修改预设名或关键词后会解除与旧口令的关联，单独移动分类保留关联。自建源口令末尾还有 16 位来源标识，接收者需预先添加相同来源地址。</p>
      <h3>选择预设来源</h3>
      <ul>
        <li><strong>Cloudflare。</strong> 预设的默认来源。提供社区统计和排行。可切换为只使用本机记录，见<a href="#privacy">联网与隐私</a>。</li>
        <li><strong>GitHub。</strong> 两个官方源共用同一套官方口令。此源只读文件，隐藏统计和排行，不请求 Cloudflare。</li>
        <li><strong>自建源。</strong> 在「设置 → 共享库 → 新增来源」填名称和 GitHub、Gitee 仓库地址，或符合目录规范的公共 HTTPS 根地址。非默认分支请使用实际目录地址。需要登录的私有页面、重定向链接无法直接读取。点「保存并启用」切换来源。</li>
        <li><strong>恢复默认。</strong> 点「恢复默认源」切回 Cloudflare，保留自建源和统计设置。删除正在使用的自建源也会切回 Cloudflare，已导入的预设仍可使用。</li>
      </ul>
      <p>同时打开相同来源的同一份目录时，软件会合并重复请求。切换来源后，新请求使用已保存的选择。</p>
      <h3>理解排行</h3>
      <p>「默认顺序」沿用来源目录。「下载最多」按同一安装成功导入同一版本计一次，浏览预览不算下载。「点赞最多」每个安装可赞一次并取消。「评分最高」按 1–5 分的平均值排序，可以改分、撤销。社区榜按页读取，无法加载时可重试或回到默认顺序。</p>
      <p>本机排行只反映本机操作。点赞、评分与照片爱心、预设收藏分别保存。换设备或重装后，统计使用的安装标识可能改变。</p>`,
  },
  {
    id: 'sync',
    group: '预设与同步',
    title: '复制粘贴与批量同步',
    html: `
      <p>例如同一组逆光照片里，已经逐张调好曝光，现在只想统一白平衡和降噪。先把一张样片调好，再只勾选要传递的参数。</p>
      <h3>先复制，再选目标</h3>
      <ol>
        <li>只选样片，离开文字输入框且不要选中文字，按 <kbd>Ctrl+C</kbd>。程序在本项目内记录这一刻的修图效果，不会替换系统剪贴板中的文字。</li>
        <li>选中其他一张或多张照片。先收起预设栏，再按 <kbd>Ctrl+V</kbd> 打开「粘贴修图效果」。打开预设栏时，系统粘贴内容也会用于识别共享口令。</li>
        <li>核对「已复制」的来源文件名和目标缩略图。点「清空」后选所需项，例如色温、色调和「调色细节」。保留「保留单张手动调整」，看提示中将跳过的张数，再点「粘贴至 N 张」。</li>
      </ol>
      <p>离开项目或移除来源照片会清除复制记录。更改样片后要传递新状态，请重新复制。需要跨项目复用时，改用<a href="#preset-files">保存预设</a>。</p>
      <h3>一次完成批量同步</h3>
      <p>让样片保持当前照片，按住 Ctrl 加选目标，再按 <kbd>Ctrl+Shift+S</kbd> 或点「批量同步设置」。多选时按 Ctrl+C 也会打开同步。顶部显示样片和目标数，可逐张增减。同步窗口的「全选照片」指本项目中除样片外的候选，可能包括图库筛选之外的照片。</p>
      <p>「已调整」选择已改动项目。「全选」也可包含数值为 0 的参数，确认会把相应值设为 0。组标题可整组勾选，也能按项目细选。取消手调保护前，先查看会覆盖多少张。点「同步至 N 张」后，选中目标照片按 <kbd>Ctrl+Z</kbd> 可撤销本张的同步。</p>
      <h3>哪些参数需要单独核对</h3>
      <table>
        <thead><tr><th>分组</th><th>同步结果与边界</th></tr></thead>
        <tbody>
          <tr><td>调色</td><td>曝光连同柔和或线性方式传递。曲线、HSL、滤镜、后调色可分别选。「调色细节」含降噪、锐化、质感等，可在 RAW 和普通照片间同步。</td></tr>
          <tr><td>人像与衣物</td><td>同步「所有人」参数和所选祛瑕方式。单人修法请用<a href="#matching">按人同步</a>。新图按自身定位处理衣物，保留本张分界和手绘修正。</td></tr>
          <tr><td>智能选区</td><td>按层勾选。「替换」更新已有选区组，「叠加」把所选层加到目标已有层上。检查总层数上限和各层次序。人物和背景需在新图上核对边缘。</td></tr>
          <tr><td>局部与构图</td><td>「局部」按相对位置复制蒙版和调整，适合构图相近的照片。「裁剪比例」单独勾选，目标按自身构图取景。手动液化、点修和原裁剪位置留在样片。</td></tr>
          <tr><td>灯光、景深与保护</td><td>灯光配置可同步，深度和分区按需重算。自动对焦重找主体，手动焦点按相对景深同步。镜头笔刷和冻结区保留各张自己的版本。</td></tr>
          <tr><td>背景与图层</td><td>勾选自定义图片背景也会复制底图，人物边缘单独计算。图层可传文字、水印和独立物件。即使取消保护，贴合原片的补片也保留。只想同步图层，可从有图层的面板进入后核对勾选。</td></tr>
          <tr><td>放大</td><td>同步超清方式后，导出时选「按照片设置」才按各张参数放大。同步完成后先用一张试导检查尺寸。</td></tr>
        </tbody>
      </table>`,
  },

  {
    id: 'export',
    group: '导出与交付',
    title: '导出照片与成片检查',
    html: `
      <p>选好照片，点顶栏「导出」或按 <kbd>Ctrl+E</kbd>、<kbd>Shift+E</kbd>。先看照片数量、命名预览和预计尺寸。可在选择文件夹前完成预览与试算。</p>
      <h3>输出格式和质量</h3>
      <ul>
        <li><strong>JPEG。</strong> 适合一般分享。图片质量范围 1%–100%，初始为 95%。质量越高通常体积越大。开启「限制文件大小」后，此数值改为质量上限。</li>
        <li><strong>PNG。</strong> 无损保存本次渲染像素，保留透明度。选中照片中只要有一张使用透明背景，整批会切到 PNG，JPEG 和大小限制停用。想让其他照片保持 JPEG，请拆成两批。</li>
      </ul>
      <p>普通导出为 8 位。想保留细微色阶，请看<a href="#precision-export">16 位 PNG 和 TIFF</a>。导出不保留完整 EXIF，也不提供 ICC 软打样，请保管好原片。</p>
      <h3>输出尺寸</h3>
      <table>
        <thead><tr><th>选项</th><th>最终尺寸</th></tr></thead>
        <tbody>
          <tr><td>原尺寸</td><td>按旋转、裁剪后的尺寸输出。本批忽略放大设置。要保留相机完整像素，先检查是否有裁剪或预设比例。</td></tr>
          <tr><td>限制长边</td><td>输入 1–65535 像素的整数。超出时按比例缩小，原本较小的照片保持原尺寸。</td></tr>
          <tr><td>按照片设置</td><td>有可用的逐张放大参数时出现。只把设过超清的照片放大 2 倍，其他照片保留原尺寸。</td></tr>
          <tr><td>放大 2 倍</td><td>整批宽高各乘 2。「经典放大」使用插值。「AI 超清」使用对应模型，可先预览细节。即使照片已设置放大，也只放大一次。</td></tr>
        </tbody>
      </table>
      <p>要放大的每张照片，最终裁剪后长边需不超过 5120 像素，且总像素不超过 8,388,608。统一放大时整批都应符合条件。按照片设置时只检查要放大的照片。更多参数见<a href="#upscale">超清放大</a>。</p>
      <h3>只对成片应用预设</h3>
      <p>「修图预设」初始为「按当前编辑」。选一款本机预设后，核对影响张数及调整项。「保留手调」默认开启，取消后允许覆盖该款包含的对应项目。预设带裁剪比例时先按各张照片构图取景，再调整输出尺寸。</p>
      <p>缺少模型时可点「打开模型中心」，返回后继续设置。若选择继续，缺少所选 AI 降噪模型时可回退经典降噪，无法完成的步骤会列入「预设提示」。临时套用不会改动图库的编辑、撤销历史和导出标记，也不会随导出方案保存。</p>
      <h3>JPEG 限制文件大小</h3>
      <ol>
        <li>选择 JPEG，勾选「限制文件大小」。输入单张上限，单位 KiB 或 MiB，可用小数。1 MiB 为 1024 KiB。例如 1.5 MiB 对应 1,572,864 字节。</li>
        <li>设置「质量上限」，点「试算本张」。程序尝试不同质量，显示实际文件大小和质量。悬停大小可看字节数。点「取消试算」或按 Esc 可停止计算。</li>
        <li>若所有尝试仍超限，该张会列为失败，程序不会写出超限文件，也不会自行缩小尺寸。提高上限或手动限制长边，再试算一次。</li>
      </ol>
      <h3>预览本张与放大检查</h3>
      <ol>
        <li>在左侧点要检查的照片。点「预览本张」，启用 JPEG 限制时点「试算本张」。初始缩略图只供构图参考。这一步会真正编码，包含最终尺寸、临时预设和压缩效果，尚未写出文件。</li>
        <li>点「放大检查」。双击重点部位或按 <kbd>1</kbd> 查看实际像素，拖动或用方向键平移。按住 Shift 加速，Home 回到中心，<kbd>0</kbd> 适应窗口。PNG 透明处显示棋盘格。按 Esc 返回导出窗口。</li>
        <li>改尺寸、格式、质量或预设后要重新预览。最近一次检查的本张成片在参数一致时可直接用于正式导出。只改文件名或文件夹不影响画面。导出完成前请保留要导出的虚拟副本。移出项目后，该副本的试算结果不能用于正式导出。</li>
        <li>点「选择文件夹」，核对位置，再点「导出 N 张」或「后台导出」。完成后点「打开文件夹」复查。想复用命名和尺寸，请看<a href="#batch">批量及导出方案</a>。</li>
      </ol>
      <h3 id="precision-export">自动选择精度与高级输出 · 16 位 PNG、TIFF</h3>
      <ol>
        <li><strong>日常使用。</strong> 新导入的 RAW、JPEG、PNG 等兼容照片默认在工作区和导出时优先使用高精度。没有精度记录的旧照片沿用普通处理。按 <kbd>Ctrl+E</kbd>，选「原尺寸」或「限制长边」。直接选 PNG 可获得 16 位无损成片，JPEG 为 8 位有损。二者都可能因编辑或资源限制切换为普通导出。</li>
        <li><strong>必须高精度时。</strong> 展开「高级输出」，勾选「高精度处理 · 不允许回退」。此时还可选 16 位无压缩 TIFF。遇到不兼容的照片、效果或资源限制时，该张会报错并停止。要保留效果继续导出，可取消勾选。导出方案会记住这项要求。</li>
        <li><strong>核对结果。</strong> 点「预览本张」或「试算本张」，再点「放大检查」。左侧显示实际处理方式和文件位深。自动切到普通导出时会说明原因，成片为 8 位。完成后选中清单里的文件复查，桌面端可点「精度回退」筛选。</li>
      </ol>
      <p>三种高精度输出都嵌入 sRGB ICC。自动回退的 JPEG 也嵌入该配置文件，文件大小限制包含这些字节。TIFF 仅供输出。工作区处理规则见<a href="#precision-preview">画布精度</a>及<a href="#precision-settings">图像处理精度</a>。</p>
      <h3 id="precision-limits">WebGPU、CPU 和普通处理分别适合哪些照片</h3>
      <p>相机 RAW 解码为线性 RGB16。JPEG、PNG、WebP 等解码为 sRGB 后共用同一高精度工作区。8 位原片的色阶不会凭空增加。作为底片导入时，透明区域自动铺白，水印与图层可以保留透明度。静态、非交错且不带 EXIF 的 16 位 RGB 或 RGBA PNG 可保留 16 位输入，支持无标记 sRGB、标准 sRGB 标记与本软件写出的 ICC。其他 16 位色彩配置、广色域或 HDR 标记可能触发普通处理。</p>
      <p><a href="#raw">RAW 显影</a>按拍摄白平衡补偿亮度并自动压缩高光。检查白纱或花瓣层次时，可点直方图右上角查看高光溢出，再调曝光和高光。切换输出处理方式后请重新预览。</p>
      <ul>
        <li><strong>WebGPU。</strong> 显卡、资源和所有编辑均适用时，使用 16F 纹理加精度补偿。基础调色可直接更新工作图预览。导出仍从原片计算。内存紧张时可暂用高精度 CPU，余量稳定后会在后续操作中尝试恢复硬件加速，无需更改设置。支持旋转、翻转、裁剪、缩小、曝光、白平衡、曲线、Cube 滤镜及径向、线性和亮度范围局部调色。羽化为 0 时转 CPU。</li>
        <li><strong>CPU FP32。</strong> WebGPU 不可用或中断时仍可高精度计算。基础锐化与颗粒、混色、蒙版笔刷、智能选区调色、五官和脸型调整、身体塑形、手动液化与后调色可由 CPU 处理。人像形变沿用已定位的关键点。不透明原背景可保留液化保护和冻结区域。</li>
        <li><strong>降噪、修饰和景深。</strong> 在「调色 → 细节 · 降噪」选择经典、AI 或混合。经典亮度和颜色降噪、锐化、美肤、肤色、衣物、发丝、补光、景深、背景模糊、污点修复和仿制都能保留底图精度。点「100% 对比」检查细纹，或点「100%」核对调整后的原尺寸画面。</li>
        <li><strong>局部素材。</strong> 图层、换入的背景照片和保存的模型修饰图仍用 8 位素材。即使输出 16 位，也无法增加这些素材自身的色阶。它们与高精度底图混合，未覆盖处保留底图精度。悬停照片尺寸或看导出预览中的「含 8 位局部素材或修饰图」。</li>
        <li><strong>普通处理。</strong> 透明输出、放大或资源不够时自动保留效果并提示。透明背景使用普通 PNG。AI 降噪限长边 12000 像素且不超过 6400 万像素，更大的 RAW 可选经典降噪。缺少模型时按原入口提示确认下载，或在「设置 → 高级设置 → 模型与算法」中查看。</li>
      </ul>
      <p>每张原文件最多 512 MiB，单边最多 65535 像素。RGB16 原图缓冲上限为 576 MiB，按宽 × 高 × 6 字节计算。输出、解码和暂存另占内存。裁剪或缩小仍需读取完整原片，实际可用尺寸还取决于解码器和剩余内存。内存紧张时先关闭占用较大的程序。</p>
      <div lang="en">
        <h3 id="precision-english">Automatic precision · RAW, 16-bit PNG, TIFF and WebGPU</h3>
        <ol>
          <li><strong>Start with a new import.</strong> RAW, JPEG, PNG and other supported photos share an RGB16 workspace. An 8-bit input retains its original range of codes. Base photos use a white background for transparency. Watermarks and image layers keep their alpha. Older photos without precision metadata use standard processing with the same white background.</li>
          <li><strong>Check the canvas.</strong> Hover over the photo dimensions to see High precision · CPU or WebGPU. Basic adjustments can use the full working preview on a fast GPU. This keeps export precision unchanged. More demanding edits may temporarily use a smaller preview. Zoom to 100% to see actual pixels. Full detail loads automatically when resources allow. The canvas and landmark previews use 8-bit images. RAW previews and exports apply the same brightness compensation based on the as-shot white balance, then compress highlights. Check bright clothing and skin tones when reopening older RAW edits.</li>
          <li><strong>Export.</strong> Press <kbd>Ctrl+E</kbd> and choose Original size or Limit long edge. High precision produces 16-bit PNG or 8-bit JPEG with an sRGB ICC profile. For uncompressed 16-bit TIFF or a strict requirement, select Advanced output → High-precision processing · No fallback. Incompatible photos stop with an error.</li>
          <li><strong>Verify.</strong> Select Preview photo or Estimate photo, then Zoom in. Check the backend and bit depth. Automatic mode uses standard 8-bit export for transparency, upscaling or insufficient resources. Check Precision fallback in the desktop export list.</li>
        </ol>
        <p><strong>Switching photos.</strong> When memory permits, ImageStride keeps the decoded preview even if you leave while an effect is updating. You can reuse cached AI denoising when adjusting exposure, contrast or shadows. Automatic high-resolution previews keep a full-size denoised image only for the current photo. Adjustments and denoising share a single decoded source. If memory pressure releases it, the next full-resolution view may need to read the file again.</p>
        <p><strong>Noise reduction.</strong> In Develop, open Detail · Denoise. Classic luminance and color filters work on floating-point samples. NAFNet and DRUNet receive normalized floating-point RGB from the high-depth source. Use 100% view to check fine textures. AI denoise supports up to 64 million pixels and 12,000 pixels per side. For larger files choose Classic. Open Settings → Advanced settings → Models &amp; Algorithms to manage downloads.</p>
        <p><strong>History and retries.</strong> Choosing an earlier step cancels any AI Denoise pass it no longer needs. If processing times out, the high-precision workspace keeps the last completed image. If no image is ready yet, it shows your other edits and a message about the missing denoise pass. Click Retry to run AI Denoise again using the decoded image.</p>
        <p><strong>Portraits.</strong> If Group Enhancement fails, use the basic detection results or click Retry Group Enhancement. For saved landmarks, use Detect again. Failed detection keeps your previous landmarks and individual edits. Natural Skin removes blemishes, evens skin tone and smooths skin for the selected person or everyone. You can undo all three in one step. If an AI step fails, it keeps its previous settings. Basic smoothing and tone adjustments still apply. Follow the tip, then click Natural Skin again.</p>
        <p><strong>Liquify background repair.</strong> In Auto mode, Smart Selection can protect the background if the first cutout fails. Choose Separate people again to retry the preferred method. If it fails, the existing mask and frozen areas stay intact.</p>
        <p>Skin retouching, clothing, healing, lighting, depth blur and non-transparent backgrounds can keep the base photograph at high precision. Text, generated layers, replacement photos and saved retouch maps use 8-bit assets. The export preview identifies these overlays. A 16-bit file cannot add detail to them.</p>
        <p>CPU FP32 can retain high precision when WebGPU is unavailable. Face and body reshaping, manual liquify, background protection and freezing work on opaque originals. PNG input must be a static, non-interlaced sRGB image without alpha or EXIF. Untagged PNGs are treated as sRGB. The precision reader accepts ImageStride’s own ICC profile. The source limit is 512 MiB and 65,535 pixels per side. The 576 MiB RGB16 buffer limit excludes output and temporary storage. Available memory can reduce these limits.</p>
      </div>`,
  },
  {
    id: 'batch',
    group: '导出与交付',
    title: '批量命名、方案和后台任务',
    html: `
      <h3>只导出已收藏照片</h3>
      <p>在图库选「筛选 → 已收藏」，按 <kbd>Ctrl+A</kbd> 全选当前可见结果，再按 <kbd>Ctrl+E</kbd>。对照窗口里的数量和缩略图。若还要继续修其他照片，选好文件夹后点「后台导出」。</p>
      <h3>文件命名和同名处理</h3>
      <ul>
        <li><strong>原文件名 + 后缀。</strong> 默认方案在原名称后加「_精修」。后缀可留空，虚拟副本使用其项目名称。名称或后缀输入上限为 48 个字符。</li>
        <li><strong>自定义名称 + 序号。</strong> 批量时可设起始序号 1–999999，序号位数可选不补零或 2–6 位。输入「仪式」、起始 42、四位数，前两张 JPEG 为 <code>仪式_0042.jpg</code> 和 <code>仪式_0043.jpg</code>。单张自定义名称不追加序号。</li>
        <li><strong>命名预览。</strong> 每组显示四张，点名字看照片和尺寸，悬停看源文件名。批量导出会优先处理已有可用缓存的照片。桌面版会尽早写入与当前设置一致且没有命名冲突的试算成片。编号和清单仍按原选片顺序排列。桌面版可在写入时预读下一张普通照片，编辑或内存紧张时自动停止预读。软件处理重名、路径符号和系统保留名。写入时遇到已有同名文件，自动追加 <code>_2</code>、<code>_3</code> 等编号。以任务清单为准。</li>
      </ul>
      <h3>保存常用导出方案</h3>
      <table>
        <thead><tr><th>常用方案</th><th>适用设置</th></tr></thead>
        <tbody>
          <tr><td>原尺寸 · JPEG 95%</td><td>裁剪后尺寸、JPEG 95%，文件名加「_精修」。</td></tr>
          <tr><td>快速预览</td><td>长边最多 1600 像素，JPEG 85%，加「_预览」，小图不放大。</td></tr>
          <tr><td>无损原尺寸 · PNG</td><td>保留裁剪后尺寸和透明度，加「_精修」。</td></tr>
        </tbody>
      </table>
      <p>设好格式、精度要求、质量、大小限制、尺寸、相关强度和命名规则后，点「保存方案」。下次从「我的方案」选取。同名可点「替换同名方案」。选中已有方案，点垃圾桶并确认可删除。</p>
      <p>「沿用上次」恢复上次完整成功导出的参数。关闭、取消或有失败项时仍沿用之前成功的设置。两种复用方式均不保存照片、文件夹授权或临时修图预设。每次需重新选目录，超清沿用当前模型选择。</p>
      <h3>查看、取消和重试</h3>
      <p>大文件采用分块写入。目标文件夹里以 <code>.imagestride-</code> 开头的 <code>.part</code> 是临时文件。若断电后仍有残留，先关闭软件，再核对并清理。外接盘不支持硬链接时，可能需要两份成片的可用空间。</p>
      <ol>
        <li>桌面端导出运行时按 Esc、点收起或「继续编辑」回到工作区。点顶栏进度或按 <kbd>Ctrl+S</kbd> 查看本次任务。切换项目后也能找回。</li>
        <li>批次按开始时的照片、版本和顺序执行。之后的编辑不会写入旧任务。按当前编辑导出完成时，仅为版本仍一致的照片添加「已导出」标记。</li>
        <li>点「失败」逐张看原因。可换文件夹、点「调整剩余项」改输出参数，再点「重试失败项」。已成功的文件留在原目录。「预设提示」和「精度回退」都表示文件已写出。前者提醒核对预设效果，后者列出<a href="#precision-export">自动切到普通导出</a>的照片。</li>
        <li>点「取消导出」后，正在写入的照片可能先完成。「继续导出」只处理剩余项。「结束任务」清除未完成列表，保留已写文件。成功后点「完成」可开始新批次。</li>
      </ol>
      <aside>同一时间处理一个批次。任务仅在本次运行期间保留，退出应用后无法续接。关闭软件前请等任务完成，核对清单和目标目录。</aside>`,
  },

  {
    id: 'shortcuts',
    group: '查阅与支持',
    title: '桌面快捷键速查',
    html: `
      <p>Windows 和 Linux 使用下列组合键，macOS 可将 Ctrl 换成 Command（⌘）。输入框中的复制、粘贴和撤销优先编辑文字。弹窗、裁剪框、画笔和布局拖动会接管部分按键。遇到快捷键无效时，先检查当前焦点及窗口。</p>
      <h3>切换位置和面板</h3>
      <table>
        <thead><tr><th>按键</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td><kbd>Ctrl+Shift+0</kbd> / <kbd>1</kbd> / <kbd>2</kbd> / <kbd>3</kbd></td><td>按住 Ctrl+Shift 加主键区相应数字，依次进入主页、图库、修图、预设。</td></tr>
          <tr><td><kbd>Ctrl+N</kbd></td><td>工作区打开本地项目窗口。在主页打开「新建项目」。</td></tr>
          <tr><td><kbd>Ctrl+O</kbd> / <kbd>Ctrl+Shift+O</kbd></td><td>导入照片或文件夹。主页新建项目，工作区追加。</td></tr>
          <tr><td><kbd>Ctrl+F</kbd></td><td>主页搜项目，工作区搜功能、参数或照片文件名。上下键选择结果，回车打开。</td></tr>
          <tr><td><kbd>Ctrl+G</kbd> / <kbd>Ctrl+T</kbd></td><td>进入图库、回到精修单图。</td></tr>
          <tr><td><kbd>Ctrl+Shift+L</kbd></td><td>在修图界面打开工作区布局。</td></tr>
          <tr><td><kbd>Ctrl+B</kbd> / <kbd>Ctrl+J</kbd></td><td>分别收放参数面板、胶片条。</td></tr>
          <tr><td><kbd>Alt+↑</kbd> / <kbd>Alt+↓</kbd></td><td>键盘聚焦右栏分类图标后调整其顺序。</td></tr>
          <tr><td><kbd>F</kbd> / <kbd>Tab</kbd></td><td>精修中切换专注。Esc 返回，或先退出当前工具。</td></tr>
        </tbody>
      </table>
      <h3>选片和版本</h3>
      <table>
        <thead><tr><th>按键</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td>← → / ↑ ↓</td><td>切换照片。图库中上下键按网格跨行，Home、End 到首尾。</td></tr>
          <tr><td><kbd>Enter</kbd> / <kbd>D</kbd></td><td>在图库打开当前照片精修。</td></tr>
          <tr><td><kbd>=</kbd> / <kbd>-</kbd></td><td>在图库增大或减小缩略图。</td></tr>
          <tr><td><kbd>I</kbd></td><td>切换照片信息浮窗。Esc 收起。</td></tr>
          <tr><td><kbd>P</kbd> / <kbd>6</kbd> 至 <kbd>9</kbd></td><td>切换收藏，或依次标红、黄、绿、蓝。按住 Shift 标记，临时反转自动前进。</td></tr>
          <tr><td>Ctrl / Shift + 单击</td><td>逐张增减其他照片，或按可见顺序连续选择。</td></tr>
          <tr><td><kbd>Ctrl+A</kbd> / <kbd>Ctrl+D</kbd></td><td>全选可见照片，或只保留当前照片。</td></tr>
          <tr><td><kbd>Ctrl+'</kbd> / <kbd>Ctrl+Shift+'</kbd></td><td>创建当前照片的虚拟副本，或批量复制选中且可见的照片。</td></tr>
          <tr><td><kbd>F2</kbd></td><td>重命名当前虚拟副本。在预设名称上可打开管理预设。</td></tr>
        </tbody>
      </table>
      <h3>画布和局部工具</h3>
      <table>
        <thead><tr><th>按键</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td>空格 / 反引号</td><td>按住临时查看原图，松开恢复。</td></tr>
          <tr><td><kbd>Ctrl+=</kbd> / <kbd>Ctrl+-</kbd></td><td>放大或缩小工作画布。也可滚动鼠标滚轮。</td></tr>
          <tr><td><kbd>Ctrl+0</kbd> / <kbd>Ctrl+1</kbd></td><td>适应窗口、100% 显示。核对最终像素请用导出窗口的「放大检查」。</td></tr>
          <tr><td><kbd>H</kbd> / <kbd>C</kbd> / <kbd>J</kbd></td><td>切换抓手、裁剪、污点修复。</td></tr>
          <tr><td>裁剪中的 X、O、R</td><td>X 交换可用的宽高方向，O 切构图线，Shift+O 反向切换，R 重置。方向键移动 1 像素，按住 Shift 为 10 像素。Enter 应用，Esc 取消。</td></tr>
          <tr><td>手动精修中的 Alt、L、[ ]</td><td>Alt 单击取样。支持的模式按 L 切换圈选与画笔，方括号调笔径。H 切平移。方向键可微调最近的有效取样点。</td></tr>
          <tr><td>算法对比中的 A、空格、B</td><td>按住可分别看左侧、原图或右侧，松开恢复对比。</td></tr>
          <tr><td>AI 选区中的 B、E、L、W</td><td>B 添加，E 擦除，局部重绘中 L 圈选，可点选时 W 加选。方括号调笔刷，Ctrl+Z、Ctrl+Y 撤销或重做选区操作。</td></tr>
        </tbody>
      </table>
      <h3>同步、历史和导出</h3>
      <table>
        <thead><tr><th>按键</th><th>操作</th></tr></thead>
        <tbody>
          <tr><td><kbd>Shift+S</kbd></td><td>打开或收起预设。聚焦预设名按回车应用。</td></tr>
          <tr><td><kbd>Ctrl+C</kbd> / <kbd>Ctrl+V</kbd></td><td>单选时复制效果，选目标后粘贴。预设展开时可粘贴共享口令。</td></tr>
          <tr><td><kbd>Ctrl+Shift+S</kbd></td><td>打开批量同步设置。多选时 Ctrl+C 也可打开。</td></tr>
          <tr><td><kbd>Ctrl+Z</kbd> / <kbd>Ctrl+Y</kbd></td><td>只撤销或重做当前照片的操作。Ctrl+Shift+Z 也能重做。</td></tr>
          <tr><td><kbd>Ctrl+E</kbd> / <kbd>Shift+E</kbd></td><td>打开导出窗口。</td></tr>
          <tr><td><kbd>Ctrl+S</kbd></td><td>查看本次应用运行中的导出任务。项目本身自动保存。</td></tr>
          <tr><td>放大检查中的 0、1、Home</td><td>适应、实际像素、回到画面中心。方向键平移，Shift 加速。Esc 返回导出。</td></tr>
        </tbody>
      </table>`,
  },

  {
    id: 'troubleshooting',
    group: '查阅与支持',
    title: '常见问题与故障排查',
    html: `
      <p>先保留原片和已写出的文件。排查时一次只改一个设置，用一张有代表性的照片复查，确认后再处理整批。</p>
      <h3>安装和打开</h3>
      <dl>
        <dt>安装时无法继续，或升级提示目录不安全。</dt>
        <dd>确认已阅读并勾选协议。检查最终安装位置和旧版位置，先将自己的照片、模型、代码和备份移出程序目录。优先使用默认位置或新的专用空目录。遇到不认识的文件请先备份并核实。</dd>
        <dt>每次启动都显示协议，或者卡在确认页。</dt>
        <dd>正文变更需要再次确认。若同一版本反复出现，检查用户数据目录是否可写、磁盘是否有空余空间。提示条款缺失时，恢复完整安装文件，保留原项目库。</dd>
        <dt>“打开帮助文档”没有反应。</dt>
        <dd>在 Windows 安装目录找 <code>app/resources/help/index.html</code>，用支持本地 JavaScript 的浏览器打开。样式或正文缺失时，核对整个 help 文件夹和默认浏览器关联。独立版应保留原目录结构。</dd>
      </dl>
      <h3>项目和原片</h3>
      <dl>
        <dt>找不到刚导入的照片。</dt>
        <dd>先核对顶栏项目名。主页导入会新建项目，工作区导入会追加。切回「全部照片」，看后台进度和跳过数量。文件夹只导入当前一层。<a href="#import">查看导入规则</a>。</dd>
        <dt>缩略图还在，为什么无法读取原片？</dt>
        <dd>检查存储卡、移动硬盘和盘符。原位置恢复后点「重新读取」，搬家后点「重新定位」。不要移出照片后再导入，否则可能丢失已有调整。<a href="#storage">找回移动的原片</a>。</dd>
        <dt>RAW 机型在列表里，仍然导入失败。</dt>
        <dd>核对实际压缩格式、机身记录方式和文件完整性，尤其是 HE / HE*。先试同机身另一张常规压缩原片。高像素 RAW 需要较多临时内存，资源紧张时可关闭其他占用较高的程序再试。<a href="#raw-decoder">查看自动回退与内存限制</a>。</dd>
        <dt>显示“仅当前页面”或无法写入项目数据库。</dt>
        <dd>先保留当前窗口，检查存放项目的设备、磁盘空间以及项目目录和用户资料目录的写入权限。若仍可操作，先另存重要成片和可复用预设。保存状态恢复前避免切换项目或重启。启动时提示项目库读取失败，请在退出后备份原数据库，勿直接删除。</dd>
      </dl>
      <h3>编辑和选片</h3>
      <dl>
        <dt>右侧参数消失，副屏只剩一个空位。</dt>
        <dd>按 Ctrl+T 回单图，退出专注。收起预设或加宽窗口，按 Ctrl+B 展开参数。独立窗可点「切换屏幕」或关闭收回。仍找不到时用 Ctrl+Shift+L 恢复默认布局。<a href="#workspace">查看双屏操作</a>。</dd>
        <dt>按 P 只收藏了一张，或者挑图收藏比预期多。</dt>
        <dd><a href="#library">图库标记</a>默认只改本张，先切换标记范围。<a href="#culling">智能挑图</a>保留当前视图外的勾选，确认前看「已勾选」和底部总数。</dd>
        <dt>粘贴总在打开共享库，或同步后部分滑杆没变化。</dt>
        <dd>先收起预设栏，在同一项目单选样片重新 Ctrl+C。检查目标、已勾选参数、手动保护和处理提示。若只有某个人未变化，核对头像和定位，参见<a href="#matching">按人同步</a>。</dd>
        <dt>修过的照片怎么恢复，重开后历史为什么空了？</dt>
        <dd>选中要恢复的照片，按 Ctrl+Z 或打开「历史」。切换项目或重启会清空会话历史，移出照片只清除本张历史。要并存两套效果请先建虚拟副本。若确认放弃本张编辑，才使用「重置效果」。</dd>
      </dl>
      <h3>下载、模型与性能</h3>
      <dl>
        <dt>共享口令无效，或者没有排行。</dt>
        <dd>核对 P、W、M 类型、完整版本号和来源，旧 IS1 口令无法使用。自建源需先添加相同地址。GitHub 源不显示排行。目录访问失败可切换官方源或改用本地文件。<a href="#hub">检查来源设置</a>。</dd>
        <dt>模型下载中断或完整性校验失败。</dt>
        <dd>核对磁盘空间和网络。在「设置 → 常用模型」或原工具点「继续下载」「重试下载」。需要系统代理或离线文件时点「自定义或导入」。普通模型可导入文件夹，生成引擎需对应的官方包。校验不通过请重新取得完整文件，勿修改文件名强行替代。<a href="#model-resume">查看断点续传说明</a>。</dd>
        <dt>有独显，为什么只显示 CPU 或生成设备不可选？</dt>
        <dd>在「设置 → 高级设置 → GPU 加速」核对显卡开关、常规 AI 设备及<a href="#models-3">最近一次推理</a>。调色、常规 AI 和生成模型的兼容性不同。在「设置 → 常用模型 → 生成模型」选择设备并重新检测，检查对应驱动、运行库与量化选项。<a href="#engine">生成引擎要求</a>。</dd>
        <dt>操作变慢、显存不足或生成失败。</dt>
        <dd>等当前任务结束，关闭占用资源的其他程序。可到「设置 → 高级设置 → 生成模型资源」点「立即释放」，改选「节省资源」，减小生成档位或减少参考图。开启节省内存模式需重启。导出失败先看原尺寸、模型和磁盘空间。<a href="#requirements">查配置建议</a>。</dd>
      </dl>
      <h3>导出和交付</h3>
      <dl>
        <dt>为什么 JPEG 变灰、放大选不了？</dt>
        <dd>先检查透明背景和临时预设，必要时分批。放大需检查最终裁剪尺寸以及所选模型。<a href="#export">查看格式和尺寸限制</a>。</dd>
        <dt>预览清楚，导出不一样。</dt>
        <dd>核对输出长边、放大方式、JPEG 质量限制和临时预设。重新点「预览本张」或「试算本张」后再「放大检查」。编辑画布不包含最终压缩。另请核对预览中的位深和<a href="#precision-limits">精度回退原因</a>，以及「预设提示」中跳过的步骤。</dd>
        <dt>部分文件失败，要重导整批吗？</dt>
        <dd>按 Ctrl+S 找到当前任务，点「失败」查原因。修复目录权限、找回原片或调整剩余项后点「重试失败项」。临时预设要换款时另开批次。<a href="#batch">查看任务处理</a>。</dd>
      </dl>
      <aside>仍需反馈时，在「帮助 → 关于与许可」核对版本和项目主页。记录操作步骤、错误原文、输入格式与尺寸、所选设备及模型。请去掉私人照片、姓名、目录路径和凭据。可先<a href="#diagnostics">查看本机日志</a>，自愿提供诊断包。</aside>`,
  },
  {
    id: 'diagnostics',
    group: '查阅与支持',
    title: '故障诊断、日志与问题反馈',
    html: `
      <p>打开「设置 → 高级设置 → 故障诊断」。英文界面的路径是 <span lang="en">Settings → Advanced settings → Diagnostics</span>。同意协议后，桌面版默认在本机记录关键事件。查看、导出和清除日志都不需要联网。</p>
      <h3 id="diagnostics-view">查看最近日志与复现问题</h3>
      <ol>
        <li>点「查看最近日志」，查看设备摘要和最近最多 100 条脱敏记录。每行是一个事件，<code>at</code> 表示发生时间（Unix 毫秒），<code>event</code> 表示事件名，<code>repeat</code> 表示合并后的发生次数。可点「刷新日志」查看新记录。</li>
        <li>遇到闪退或卡顿，先记下出现问题的大致时间和最后一步操作。若能安全复现，先确认项目已保存，再勾选「详细日志（15 分钟）」，用练习图重试。详细模式只增加之后的记录，无法补回之前遗漏的事件。</li>
        <li>复现后可立即取消勾选。满 15 分钟或重启应用后，详细模式自动关闭，关键事件仍会记录。点「返回高级设置」可回到上一页。关闭故障诊断页面不会提前结束详细记录。</li>
      </ol>
      <h3 id="diagnostics-share">导出诊断包与 GitHub Issues</h3>
      <ol>
        <li>点「导出诊断包（ZIP）」。另存窗口默认指向下载目录，可改选其他位置或取消。程序不会覆盖已有文件，请用新文件名保存。保存成功后，程序会尝试在文件管理器中定位 ZIP。</li>
        <li>在本机解压并检查三份文本。<code>events.jsonl</code> 是当前仍保留的事件，可多于预览中的 100 条。<code>system.txt</code> 是设备与系统摘要。<code>README.txt</code> 包含复现步骤模板。设备信息、故障时间和操作记录也可能有隐私，请先检查。</li>
        <li>点「打开 GitHub Issues」只会通过浏览器联网打开项目的公开问题页，不会自动提交问题或上传文件。新建问题时写明软件版本、复现步骤、预期和实际结果。<strong>诊断包自愿提供</strong>，检查无误后再手动附加，也可只提交文字。</li>
      </ol>
      <aside class="warning">公开反馈无需提供私人照片。请勿上传整个用户资料目录、项目数据库或 RAW 缓存。检查错误提示和截图，移除姓名、账号、文件路径及凭据。<a href="#privacy">了解联网与隐私</a>。</aside>
      <h3 id="diagnostics-storage">记录范围、保留上限与清除</h3>
      <p>普通和详细日志都按白名单保留事件及字段，例如时间、应用版本、设备类别、处理方式、耗时与错误代码。不记录照片、文件名、路径、提示词或凭据。诊断功能不做遥测，不自动上传日志，也不生成内存转储。</p>
      <p>主进程在内存中最多暂存 256 条。启动后约 5 秒写入首批，此后有新事件时通常约 60 秒异步写入一批。严重异常和退出时会尽力保存。重复事件可能合并，记录过多时会丢弃部分事件。强制结束或断电可能使最近的记录丢失。</p>
      <p>日志位于<a href="#storage">专用缓存目录</a>下的 <code>diagnostics/</code>，最多保留 4 个文件，每个不超过 1 MiB，写满后轮换最早的文件。若提示日志不完整，请检查磁盘剩余空间和目录权限。</p>
      <p>点「清除本地日志」后选「确认清除」或「取消」。清除无法撤销，不会删除已导出的 ZIP，也不会停止后续记录。要删除已导出的诊断包，请到另存位置单独删除。</p>`,
  },

  {
    id: 'storage',
    group: '查阅与支持',
    title: '项目备份与原片重新定位',
    html: `
      <p><a href="#projects">新建或打开项目</a> · <a href="#storage-english" lang="en">Backup, migration and missing originals</a></p>
      <h3>迁移旧项目</h3>
      <ol>
        <li>升级前正常退出软件，备份完整用户资料、原片和旧版生成图片。降级时请使用这份备份。</li>
        <li>从 1.1.0 升级后，首次启动会自动迁移所有项目，包括回收站中的项目。Windows 保存到与 <code>app</code> 同级的 <code>projects</code>。只读安装、Linux 和 macOS 使用文档目录下的 <code>ImageStride/Projects</code>。全部通过校验后进入项目首页。</li>
        <li>意外退出后重新启动即可续接。若提示迁移失败，仍可打开旧项目。检查目标磁盘的空间、权限和旧版生成图片，必要时在首页更改「默认项目目录」，再点「迁移旧项目」。</li>
        <li>重试后若出现「旧迁移副本」，可逐份查看位置。确认当前项目无误后，再删除已通过复核的副本。已改动、被占用或无法核实的文件会保留。</li>
        <li>打开新项目检查照片、图层和调整，做好备份。旧库数据会保留到你主动点「释放旧库空间」并确认。释放前请保持迁移的项目都可访问。缺少文件时先用「定位项目文件」恢复关联。完成释放后，才能把迁移的项目移出本机列表。</li>
      </ol>
      <p>预览损坏时显示默认缩略图。损坏的预设会隐藏，原记录和项目中已应用的效果保留。本机项目列表不可用时，点「打开项目文件」仍可继续修图和保存。先备份用户资料，再从备份恢复本机列表和预设。</p>
      <p>Linux 默认资料目录为 <code>~/.config/ImageStride</code>（设置 XDG_CONFIG_HOME 时使用该位置），macOS 使用 <code>~/Library/Application Support/ImageStride</code>。迁移前先退出软件并备份资料和原片。切换系统时请保留文件名大小写。无法核对时请返回原系统检查。用「自定义或导入」复用经校验的模型文件，生成运行库需在新系统重新安装。</p>
      <p>Windows 版默认资料目录为 <code>%APPDATA%\\ImageStride</code>，可粘贴到资源管理器地址栏。普通导入的原片留在原目录。应用保存位置和编辑状态，只有数据库不足以恢复整组作品。</p>
      <p>Windows 新装后，<code>ImageStride</code> 下的 <code>app</code> 放程序，<code>engines</code> 放专用引擎，<code>cache</code> 放临时文件、共享库缓存和日志。程序位置不可写或使用 Linux、macOS 时，资源存放在用户资料目录，缓存使用 <code>asset-cache</code>。升级不会自动搬走旧模型和引擎。请在<a href="#model-folders">存储管理</a>查看实际模型路径。</p>
      <h3>需要保留哪些数据</h3>
      <table>
        <thead><tr><th>位置</th><th>内容与注意事项</th></tr></thead>
        <tbody>
          <tr><td>原片文件夹</td><td>保存实际照片。虚拟副本共享原片。保留原文件名、目录结构和原始内容，避免就地替换。</td></tr>
          <tr><td><code>.isproject</code></td><td>单个项目的原片引用、缩略图、标记、调整、蒙版、图层母版和已加入项目的生成图片。可能包含人脸坐标、局部像素和文字。</td></tr>
          <tr><td><code>library.sqlite3</code></td><td>本机项目索引、默认目录、个人预设和尚未释放的旧库数据。</td></tr>
          <tr><td><code>generated/</code></td><td>旧项目引用的生成 PNG。迁移时会把所需图片存入独立项目，原有 PNG 仍保留。</td></tr>
          <tr><td>编辑器本地存储</td><td>外观与算法偏好、预设分类收藏、工作流、图库筛选排序、导出方案等。需要迁移配方时，另行导出原生文件。</td></tr>
          <tr><td><code>models/</code>、<code>diffusion/</code>、<code>engines/</code></td><td>视觉模型、千问权重和专用引擎的默认位置。另行备份<a href="#model-folders">自选模型目录</a>和外部关联的权重。<code>model-locations.json</code> 记录自选位置与托管文件归属。</td></tr>
          <tr><td><code>vision-backends-v1.json</code></td><td>常规 AI 设备选择用的本机性能记录，含耗时、内存变化和失败标记。无需迁移。</td></tr>
          <tr><td><code>diagnostics/</code></td><td>本机诊断日志，无需随项目迁移。可从<a href="#diagnostics-storage">故障诊断</a>中清除。</td></tr>
          <tr><td><code>last-raw-v1.cache</code></td><td>可选的单张 RAW 启动缓存，含完整未编辑画面。默认关闭。可在「设置 → 高级设置」停用并清除，或单独清除旧版缓存。</td></tr>
          <tr><td><code>hub/</code></td><td>共享库来源配置、本机互动记录及启用统计时的随机标识。请勿作为公开反馈附件。</td></tr>
        </tbody>
      </table>
      <h3 id="uninstall-options">Windows 卸载时会删除什么</h3>
      <ul>
        <li>默认只勾选「清除临时文件、缓存和日志」。已加入项目的 AI 生成图片属于项目资产。</li>
        <li>勾选「删除 AI 模型和运行库」可清理默认、当前和旧位置中确认归属的模型、下载断点和运行库。引擎仅清理有安装凭据的专用目录中的程序文件。额外文件、共享模型及无法确认的内容均保留。</li>
        <li>「删除本地项目和个人数据」默认关闭。二次确认后可删除本机索引、旧库、偏好及可确认归属的旧版生成图片。请先备份。独立的 <code>.isproject</code> 文件保留。</li>
      </ul>
      <p>原片和已导出的照片均保留。升级、静默安装和静默卸载不会执行上述清理。</p>
      <h3>备份前后</h3>
      <ol>
        <li>确认需要的 AI 候选已另存或加入图层。等导入与导出结束，确认顶栏「已保存到本机」，正常退出应用再复制资料。</li>
        <li>在主页点项目卡片的「… → 备份项目」，选一个新文件名。备份与原项目共用身份，原项目在线时无法把备份登记成第二个项目。旧文件离线时可选「定位项目文件」恢复。若要继续保留原始备份，先复制一份供编辑。</li>
        <li>把普通原片、导出成片和用户资料分开备份。用 U 盘带走项目时，保持项目文件与原片之间的目录结构。等保存完成，正常退出再拔盘。不要在两台电脑上同时编辑同一个项目。模型、引擎和缓存由各台电脑独立管理。</li>
        <li>检查备份的文件数量、大小及代表性原片能否打开。换电脑前另存常用的 <code>.ispack</code> 和 <code>.isflow</code>。没有确认新库完整之前，请保留原备份，避免覆盖已有项目库。</li>
      </ol>
      <h3 id="missing-project">项目文件缺失</h3>
      <p>项目移动、U 盘未连接或在文件管理器中删除了 <code>.isproject</code>，主页都会保留条目，不会新建空文件替代。先接回设备，路径变化时点卡片「… → 定位项目文件」。编辑中的项目文件被删除或替换后，软件会停止向它保存。</p>
      <p>误删后请从系统回收站恢复文件，或定位到同一项目备份的可写副本。普通原片和导出照片仍在，主页条目本身无法还原编辑、图层和内嵌生成图。只想清理列表时，把条目移至应用内「回收站」，再点「… → 移出列表」。</p>
      <h3>找回移动过的原片</h3>
      <p>软件先按项目文件的相对位置查找，再尝试适用于本机的原绝对路径，核对文件大小与内容抽样。只带走项目文件时，已有缩略图和修图记录仍保留。需要原片的编辑和原尺寸导出要等找回原片后才能继续。</p>
      <ol>
        <li>出现「原片缺失」时，若只是移动硬盘断开，接回原位置后点「重新读取」。已搬到新目录时点「重新定位」，选同名真实原片。虚拟副本也按原片文件名查找。</li>
        <li>核对系统确认框的新路径、关联数量和内容提示。Windows 可能会把缩写的目录名展开为完整名称。确认后，同项目中原路径和识别记录一致的关联副本可一起恢复，保留各自调整。</li>
        <li>整组移动时可点「定位文件夹」，选择包含当前同名原片的新目录。「一并检查同目录其他原片」只检查这一层。仍可读取、无法核验、名称或抽样不一致、使用链接或权限不足的文件会跳过。</li>
        <li>按找回和跳过的张数复核。旧记录没有内容抽样时，需要逐张核对，尤其要防止存储卡之间同名照片混淆。内容抽样只检查部分数据，仍应人工确认画面。</li>
      </ol>
      <h3 id="storage-english" lang="en">Back up projects, migrate a library and relink originals</h3>
      <div lang="en">
        <p>Use <strong>… → Back up project</strong> on Home and pick a new filename. Each <code>.isproject</code> stores thumbnails, flags, edits, masks, layer masters and adopted generated images. Back up imported originals, exports and personal presets separately. A backup keeps the project identity. If the original project file is offline, use <strong>Locate project file</strong> to reconnect a working copy.</p>
        <p><strong>Project file missing</strong> can mean the drive is offline or the file was moved or deleted. ImageStride keeps the entry without creating a replacement. Reconnect the drive, restore the file from your system trash or locate a writable copy of the backup. Deleting the project leaves ordinary originals and exports intact. The list alone cannot recover edits, layers or embedded images. If the open file is deleted or replaced, ImageStride stops saving to it.</p>
        <p>For a USB drive, keep the project and originals together in the same folder layout. Wait for <strong>Saved locally</strong> and quit before unplugging. Open the project on only one computer at a time. Models, engines and caches stay local.</p>
        <p>ImageStride checks relative paths first, then compatible absolute paths. It checks size and sampled content. For <strong>Original missing</strong>, reconnect the drive and click <strong>Reload</strong>, or choose <strong>Relink</strong> for one file or <strong>Relink folder</strong> for a folder containing that same filename. Confirm the matching files. Thumbnails cannot replace originals for editing or full-size export. Verify older, unsampled photos individually on the original system.</p>
        <p>Back up your user profile and originals before upgrading. On the first launch after upgrading from 1.1.0, ImageStride automatically migrates and verifies all projects, including Trash. Windows uses <code>projects</code> beside <code>app</code>. Read-only installations, Linux and macOS use <code>ImageStride/Projects</code> in Documents. Restart to resume after an interruption. If migration fails, the old library stays available. Check disk space, permissions and generated images. On Home, change the <strong>Default project folder</strong> if needed and select <strong>Migrate projects</strong> to retry. Check and back up the new files before choosing <strong>Free up space</strong> to remove the old library data. Keep all migrated files available for the final check. You can then remove migrated projects from the list.</p>
        <p>After a retry, use <strong>Earlier copies</strong> to review any extra files. Check the current project before confirming deletion. Changed, busy or unverifiable copies are kept.</p>
        <p>Damaged previews use a placeholder. Broken presets are hidden. Their records and edits already applied to projects are kept. If the local list is unavailable, choose <strong>Open project file</strong> to keep editing and saving. Back up your profile before restoring the list and presets from a backup.</p>
      </div>`,
  },
  {
    id: 'privacy',
    group: '查阅与支持',
    title: '本机处理、联网与隐私',
    html: `
      <p>照片编辑和 AI 推理在本机执行。阅读本手册、搜索章节或机型都无需联网。应用访问共享库、获取模型、检查更新或打开外部主页时，会产生相应网络请求。</p>
      <p>应用更新使用 GitHub 官方发行页和发行文件服务。默认在启动时联网检查新版，也可在<a href="#settings">设置与更新</a>中关闭。手动检查或主动下载也会连接 GitHub。更新请求不发送照片、项目、提示词或设备清单，不会自动下载或安装。</p>
      <h3>保存在本机的内容</h3>
      <ul>
        <li>项目会保存原片引用、缩略图、参数和编辑所需的坐标、蒙版、图层等数据。按人匹配的特征向量不会写入项目。将<a href="#storage">项目备份</a>视作私人资料。</li>
        <li>常规 AI 的<a href="#models-3">设备选择</a>可在本机缓存性能记录。记录不含照片、文件路径或提示词，不发送给统计服务。</li>
        <li>同意协议后，桌面版默认记录本机关键事件。<a href="#diagnostics">故障诊断</a>只保留白名单字段，不自动上传。打开 GitHub Issues 时浏览器会联网访问公开页面，是否分享诊断包由你决定。</li>
        <li>RAW 启动缓存默认关闭。启用后可能保留最近一张完整解码画面，应用未另行加密。共享电脑或处理敏感照片前，请检查并<a href="#raw">清除旧缓存</a>。</li>
        <li>首次同意协议会记录确认时间、版本和正文摘要。确认本身不会把照片上传给作者。卸载程序后，项目、生成文件、缓存和独立模型库仍可能保留。</li>
      </ul>
      <h3>哪些操作需要网络</h3>
      <p>安装向导只记录你选的「轻量模型」「精细模型」或「暂不下载」。同意协议或在设置中切换档位都不会启动模型下载。主动确认下载后，模型与引擎下载会访问相应仓库、镜像或用户选择的代理。进入共享库会按所选来源请求目录、检索表、示例、配方和相关信息。服务方能看到请求的资源和建立连接所需的网络信息。点项目主页会交给系统浏览器打开。</p>
      <p>只做离线编辑时，安装时选「暂不下载」，按需<a href="#models-2">导入已核对的本地文件</a>。预设和工作流可用本机已有条目。使用外部提供的图片、提示词或模型前请核对其来源和授权。</p>
      <h3>关闭或恢复社区统计</h3>
      <ol>
        <li>点「设置 → 共享库」，编辑 Cloudflare 的统计服务。在「高级 · 统计服务」清空统计服务地址，再点「保存统计设置」。后续使用本机记录，普通目录和文件下载仍需联网。</li>
        <li>要重新启用，点「恢复官方统计地址」并保存。这只改统计配置。「恢复默认源」用于把选定类别切回 Cloudflare。</li>
        <li>也可将预设切到官方 GitHub 来源。该来源只读取文件，不向 Cloudflare 请求统计，不显示下载、点赞、评分或排行。新建来源默认关闭社区统计。</li>
      </ol>
      <p>Cloudflare 默认启用社区统计。启用时按来源和统计服务地址分别生成随机安装标识，可关联同一安装的互动。请求可能含资源类别、目录版本、条目标识、版本、排序、分页游标及下载、点赞、评分动作和值。筛选后查看排行还会发送匹配条目在目录中的位置，服务方可据此了解匹配范围。</p>
      <p>统计请求不含照片、人脸特征、选区、文件路径、搜索词或提示词。关闭统计会停止后续相关请求。已经发出的信息由相应服务方管理。</p>
      <aside>公开分享前请逐项检查预设名、分类、关键词、前后图和可见图层，工作流还应核对提示词。导出预设时可选择「不带预览」。</aside>`,
  },
  {
    id: 'license',
    group: '查阅与支持',
    title: '用户协议与许可',
    html: `
      <p>常规 AI 的可选 CUDA 执行器来自微软 ONNX Runtime。驱动、CUDA 与 cuDNN 由用户另装。Linux 解码器使用 GCC libgomp，AppImage 含 type2-runtime。Mac 解码器随附 LLVM OpenMP。各自许可见应用资源的 licenses 目录。</p>
      <p><span data-product>ImageStride</span> · 桌面版　© 2026 handsomer89</p>
      <h3>在哪里阅读完整条款</h3>
      <p>返回应用，点右上角「帮助 → 关于与许可」。在目录选择「用户协议」、软件许可证或第三方声明，正文可滚动、选择和复制。安装目录的 <code>resources/licenses/</code> 也保留相关文件，<code>ImageStride-terms.txt</code> 合并了用户协议与软件许可证。</p>
      <h3>ImageStride 自有内容</h3>
      <p>除另有标注外，ImageStride 有权许可的自有源代码、程序、文档和素材采用<strong>知识共享署名—非商业性使用—相同方式共享 4.0 国际许可协议（CC BY-NC-SA 4.0）</strong>。以下为随附用户协议的阅读提示。</p>
      <ul>
        <li>可以为非商业目的复制、分享和改编。需要许可的商业用途，请另向相应权利人取得授权。</li>
        <li>公开分享时合理署名、说明来源和修改，保留随附的版权、许可及免责等声明，提供许可原文或链接。</li>
        <li>分享改编作品时，对自己的贡献采用相同许可、相同许可要素的后续版本或 CC 认可的兼容许可。完整条件和例外见随附许可证。</li>
      </ul>
      <h3>第三方组件、模型和你的作品</h3>
      <p>第三方代码、图标、示例素材、引擎和模型权重适用各自许可。LibRaw 解码器与本手册的离线相机索引适用 CDDL 1.0，详见「LibRaw 解码器与许可」。千问图像 2.1 公开权重仅限非商业研究或评估，请查阅「千问 2.1 生成模型与授权」。</p>
      <p>照片、提示词、预设和成片不会仅因使用软件而自动适用本软件许可。若作品使用了第三方素材，请分别核对相应授权。有关项目、模型下载和统计的数据说明，见<a href="#privacy">联网与隐私</a>。</p>`,
  },
)
