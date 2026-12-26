import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { desktop } from '../platform/desktop'
import thirdParty from '../../THIRD_PARTY_NOTICES.md?raw'
import license from '../../LICENSE?raw'
import faceLicense from '../../third_party/pico/LICENSE?raw'
import visionNotice from '../../third_party/vision-models/NOTICE.md?raw'
import runtimeNotice from '../../third_party/onnxruntime/NOTICE.md?raw'
import modelNotice from '../../third_party/mediapipe/NOTICE.md?raw'
import rawNotice from '../../desktop/raw/NOTICE.md?raw'
import generationNotice from '../../third_party/qwen-image/NOTICE.md?raw'
import generationLicense from '../../third_party/qwen-image/LICENSE?raw'
import agreement from '../../USER_AGREEMENT.txt?raw'
import { About } from '../features/appearance/Settings'

export function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    // React's autoFocus runs before showModal and cannot focus a hidden
    // descendant. Give the input priority over the header's close button.
    node.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
  }, [])
  return (
    <dialog
      className="popup"
      ref={dialog}
      onCancel={close}
      aria-label={title}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div>
        <div className="modal-head">
          <b>{title}</b>
          <button onClick={close} aria-label="关闭">
            <X size={17} />
          </button>
        </div>
        <div className="modal-content">{children}</div>
      </div>
    </dialog>
  )
}

export function Help() {
  return (
    <>
      <div className="keys">
        {[
          [desktop ? '照片 / 文件夹导入' : '导入照片', desktop ? 'Ctrl + O / Ctrl + Shift + O' : 'Ctrl + O'],
          ['导出所选', desktop ? 'Ctrl + E / Shift + E' : 'Ctrl + E'],
          ...(desktop
            ? [
                ['新建本地项目', 'Ctrl + N'],
                ['主页 / 图库 / 精修 / 创意', 'Ctrl + Shift + 0 / 1 / 2 / 3'],
                ['图库 / 单图精修', 'Ctrl + G / Ctrl + T'],
                ['放大 / 缩小', 'Ctrl + = / -'],
                ['适应窗口 / 100%', 'Ctrl + 0 / 1'],
                ['预设列表 / 导出任务', 'Shift + S / Ctrl + S'],
                ['照片信息 / 定位人脸框', 'I / F6'],
                ['单张复制 / 粘贴修图效果', 'Ctrl + C / V'],
              ]
            : []),
          ['连续选择 / 多选', 'Shift / Ctrl + 单击'],
          ['同步到选中图片', 'Ctrl + Shift + S'],
          ['全选 / 取消多选', 'Ctrl + A / D'],
          ['上一张 / 下一张', '← / →'],
          ['按住看原图', '~ 或空格'],
          ['显示或隐藏面板', 'Tab / F'],
          ['抓手 / 裁剪 / 污点修复', 'H / C / J'],
          ['星级 / 留用 / 排除 / 清旗', '0 – 5 / P / X / U'],
          ['红、黄、绿、蓝色标', '6 – 9'],
          ['搜索工具与照片', 'Ctrl + F'],
          ['创建虚拟副本', "Ctrl + '"],
          ['批量创建虚拟副本', "Ctrl + Shift + '"],
          ['撤销 / 重做', 'Ctrl + Z / Y'],
          ['重置单项', '双击滑杆名称'],
        ].map(([name, hotkey]) => (
          <div key={name}>
            <span>{name}</span>
            <kbd>{hotkey}</kbd>
          </div>
        ))}
      </div>
      <About legal={false} />
      <p>
        {desktop
          ? 'Ctrl + Shift + O 导入文件夹，Ctrl + F 查找照片、工具。项目保存在本机 SQLite 数据库，引用原始文件。移动照片后可重新定位同名原片。'
          : '照片副本和调整保存在当前浏览器的本地存储中，请保留原片并及时导出。'}
        历史记录仅在本次打开项目期间可用。
      </p>
      <p>示例照片由 AI 生成。人像工具在本机运行，可能漏检或误选。创意页可编辑图层或批量应用配方。</p>
      {desktop && (
        <>
          <p>
            裁剪中按 Enter 应用，Esc 取消，R 重置，X 切换横竖，O 切换构图线。方向键微调，按住 Shift 加速。
          </p>
          <p>
            在「预设 → 推荐 → 一键出片」悬停看效果，双击套用。用「明细」选择调色、五官、体态或衣物，调强度后按
            Esc 退出预览。用「保存整套」复用已调参数，用「导入」接收本地模板或口令。
          </p>
          <p>
            「多图色彩统一」以样片为参考。「后调色」可按住调整前对照单组效果。用「修补」圈选后拖到取样处，「仿制图章」按
            Alt 取样，「智能消除」自动找相近纹理。
          </p>
          <p>
            进「创意 → AI 工具」可直接搜局部替换、移除飞鸟或建筑修复。W 点选物件，B 涂抹，E 擦除，Ctrl + Z
            撤回一笔。 查看透明补片后可添加为图层。千问 2.1 需要本机 ComfyUI
            环境和独立模型，公开许可仅限非商业研究与评估。
          </p>
          <p>
            点击顶栏「模型与算法」选择默认方案或按需下载。优先国内直连，支持离线导入，推理留在本机。已保存的修补和蒙版可以离线重用，AI
            降噪和超清在导出时仍需要对应模型。
          </p>
          <p>
            「算法选择」中有两种可用方案时，可在「本图对比」里拖动分割线，按住 A、空格、B
            分别看左侧、原图和右侧。合照试算美肤时可点头像换人。更改默认选择不会重做已保存的编辑。
          </p>
          <p>
            RAW 可在「调色」开启高光保护，再点「一键降噪」。到「细节 · 降噪」点「100%
            对比」查看局部。暗部留意彩斑， 白纱和花束可试「亮部细节」。在「光影」中点选灯位或对焦区域，按 Esc
            退出定位。
          </p>
          <p>
            进「衣物」为上衣和下装分别调去皱。花束被识别成衣料时，点「保护手持物」排除，用画笔修正边缘。
            导出时可以只给成片套预设。点「预览本张」或「试算本张」，再放大检查成片。
          </p>
          <p>
            跨照片人物匹配需核对头像并确认同步。瘦脸瘦身时可先在「人像」开启液化背景修复，再用冻结笔刷保护墙线和门框。
          </p>
          <p>
            人像面板按需识别面部与姿态。点击头像可单独精修，点击小锁可分开调整左右侧。自动祛斑可能影响痣或雀斑，请按住空格对照原片。
          </p>
          <p>
            「局部」支持智能选区和手动补画。「背景」可替换证件照底色、虚化或导出透明 PNG。在「质感」或「创意 →
            AI 工具」中先看局部对比，再启用二倍超清导出。模型可能推测错误纹理，请复核原图。
          </p>
        </>
      )}
      {[
        ['用户协议', agreement],
        ['ImageStride · 个人非商业使用许可 1.0', license],
        ...(!desktop ? [['本地人脸检测 · pico', faceLicense]] : []),
        ['第三方组件许可', thirdParty],
        ...(desktop
          ? [
              ['关键点和分区模型 · MediaPipe', modelNotice],
              ['合照、精修、抠图和超清模型', visionNotice],
              ['千问 2.1 生成模型与授权', generationNotice + '\n\n' + generationLicense],
              ['推理引擎 · ONNX Runtime', runtimeNotice],
              ['LibRaw 解码器与许可', rawNotice],
            ]
          : []),
      ].map(([name, text]) => (
        <details key={name}>
          <summary>{name}</summary>
          <pre>{text}</pre>
        </details>
      ))}
    </>
  )
}
