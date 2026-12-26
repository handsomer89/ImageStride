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

export function Popup({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    dialog.current!.showModal()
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
          ['导入照片', 'Ctrl + O'],
          ['导出所选', 'Ctrl + E'],
          ['连续选择 / 多选', 'Shift / Ctrl + 单击'],
          ['同步到选中图片', 'Ctrl + C'],
          ['选择所有照片', 'Ctrl + A'],
          ['上一张 / 下一张', '← / →'],
          ['按住看原图', '~ 或空格'],
          ['显示或隐藏面板', 'Tab'],
          ['抓手 / 裁剪 / 污点修复', 'H / C / J'],
          ['星级 / 切换旗标', '0 – 5 / P'],
          ['红、黄、绿、蓝色标', '6 – 9'],
          ['搜索工具与照片', 'Ctrl + F'],
          ['创建虚拟副本', "Ctrl + '"],
          ['撤销 / 重做', 'Ctrl + Z / Y'],
          ['重置单项', '双击滑杆名称'],
        ].map(([name, hotkey]) => (
          <div key={name}>
            <span>{name}</span>
            <kbd>{hotkey}</kbd>
          </div>
        ))}
      </div>
      <p>ImageStride {desktop ? desktop.version + ' · Windows 桌面版' : '0.2 · 浏览器版'}</p>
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
            点击顶栏「模型与算法」选择默认方案或按需下载。优先国内直连，支持离线导入，推理留在本机。已保存的修补和蒙版可以离线重用，AI
            降噪和超清在导出时仍需要对应模型。
          </p>
          <p>
            「算法选择」中有两种可用方案时，可在「本图对比」里拖动分割线，按住 A、空格、B
            分别看左侧、原图和右侧。合照试算美肤时可点头像换人。更改默认选择不会重做已保存的编辑。
          </p>
          <p>
            在「调色 → 细节 · 降噪」检查噪点、颜色和锐化。点击「100%
            对比」可拖动查看原片局部。在「光影」中点选灯位或对焦区域，按 Esc 退出定位。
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
        ['ImageStride · MITNC-1.1', license],
        ...(!desktop ? [['本地人脸检测 · pico', faceLicense]] : []),
        ['第三方组件许可', thirdParty],
        ...(desktop
          ? [
              ['关键点和分区模型 · MediaPipe', modelNotice],
              ['合照、精修、抠图和超清模型', visionNotice],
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
