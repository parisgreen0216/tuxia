# 图匣 · Page Image Folders

图匣是一个面向 Windows 的网页图片采集、筛选与下载桌面工具。

当前版本为 **0.6.0（功能闭环测试版）**：普通模式由 Electron 主进程直接读取公开网页；此外支持通过隔离的内置浏览器运行动态网页，以右键、框选或“采集全页”方式加入图片，最后回到统一筛选、排序和编号下载流程。

## 当前能力

- 输入网页地址，由 Electron 主进程直接读取公开网页的静态 HTML
- 提取 `<img>`、`srcset`、部分懒加载地址、页面元信息和行内背景图
- 将同一 `img` / `picture` / 明确图片链接中的多个尺寸归为一个图片条目
- 6 路并发流式探测候选图片真实尺寸，不受渲染进程 CORS 限制
- 卡片显示真实尺寸、原图可信度和集中阈值控制的小图提示
- 显示缩略图并按格式筛选，支持小/中/大三档、大图预览和拖动排序
- 使用 `WebContentsView` 打开动态网页，使用独立持久化 Session 保存 Cookie
- 右键图片立即按选择顺序加入；再次右键同一图片即取消
- 在隔离世界中拖出矩形框选图片，支持靠近滚动区域边缘时跨屏继续框选
- 框选会忽略已采集的重复地址，但不会反向取消已有条目
- “采集全页”自动识别文档或内部滚动容器，从顶部逐步滚动并扫描渲染后的 DOM 图片
- 全页采集持续触发 Lazy Load、逐步更新已选计数，并在稳定到底后按视觉顺序校正结果
- 全页采集参数可调整并持久化；中途停止会保留已发现图片并恢复开始前的位置
- 验证右键图片的 `srcURL` 和链接候选，优先采用实际尺寸更大的有效图片
- 抓取完成后默认全部勾选，筛选和重新渲染不会丢失选择状态
- 记住上一次使用的普通 Windows 保存目录
- 从目录最大纯数字图片编号之后继续，支持手动起始编号
- 由主进程以 4 路并发、每张最多 3 次的方式流式下载
- 根据响应 Content-Type 优先保留实际图片格式
- 下载失败后可选择保留空号或压缩为连续编号

> 当前版本不做内容 Hash 去重；跨域 iframe 内部图片也不在主页面框选范围内。

## 漫画下载（开发中）

“漫画下载”入口可识别章节目录，按所选章节顺序逐章解析、下载并校验。每章图片从 `001` 独立编号；一章有缺页时不会重排后续页码，也不会被标为完成。任务文件保存在作品目录的 `.tuxia-comic-task.json`，下次选择该目录可继续任务或只重试未完成章节。暂停会停止派发新页，等待已在途下载落盘后记录状态。

目前以《寄宿日記》的前三话验证了流程；并未执行130话整本下载。对于带认证参数的图片地址，图匣会拒绝将敏感链接写进任务文件，而不是保存令牌。该能力仍属开发阶段，不计入上方 0.6.0 的稳定功能范围。

## 开发环境

- Windows
- Node.js 22.12 或更高版本
- Electron 44.2.0

安装依赖：

```bash
npm install
```

启动桌面应用：

```bash
npm start
```

运行基础测试：

```bash
npm test
```

运行真实 Electron 浏览器集成测试：

```bash
npm run test:electron
```

按需运行公开网页验收（需要网络）：

```bash
npm run test:public
```

## 项目结构

```text
tuxia/
├── src/
│   ├── main/
│   │   ├── main.cjs             # Electron 主进程、窗口和受限 IPC
│   │   ├── page-fetcher.cjs     # HTML 直取、重定向、解码和响应保护
│   │   ├── preload.cjs          # 主进程与渲染进程的安全边界
│   │   ├── download-manager.cjs # 流式并发下载和失败处理
│   │   ├── image-probe.cjs      # 候选图片流式尺寸探测
│   │   ├── browser-mode.cjs     # WebContentsView、Session、导航和右键监听
│   │   ├── browser-assist.cjs   # 隔离世界框选、滚动根识别和全页采集
│   │   ├── numbering.cjs        # 目录扫描、格式和编号规则
│   │   └── settings.cjs         # 保存目录、缩略图和滚动参数的简单配置
│   └── renderer/
│       ├── app.js            # 渲染进程流程编排
│       ├── browser-api.js    # 内置浏览器受限 IPC 封装
│       ├── browser-capture.js # 临时采集队列和候选解析协调
│       ├── browser-ui.js     # 浏览器工具栏与已选缩略图区
│       ├── page-fetcher.js   # 受限网页读取 IPC 封装
│       ├── collector.js      # HTML 解析与图片地址采集
│       ├── candidate-utils.js # srcset、候选选择和可信度
│       ├── image-probe.js    # 尺寸探测 IPC 封装
│       ├── downloader.js     # 受限桌面下载接口封装
│       ├── image-model.js    # 统一图片数据模型
│       ├── image-queue.js    # 图片队列、选择和顺序状态
│       ├── preview-state.js  # 大图预览导航和缩放状态
│       ├── ui.js             # 页面渲染与交互
│       └── url-utils.js      # URL 纯逻辑
├── test/                     # Node 内置测试
├── app.js                    # 渲染进程入口
├── index.html                # 现有 UI 结构
├── style.css                 # 现有视觉基准
└── package.json
```

## License

MIT
