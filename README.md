# 图匣 · Page Image Folders

图匣是一个面向 Windows 的网页图片采集、筛选与下载桌面工具。

当前版本为 **0.6.0（功能闭环测试版）**：普通模式由 Electron 主进程直接读取公开网页；此外支持通过隔离的内置浏览器手动浏览网页，以右键或框选方式按顺序采集，并可受控地逐步自动滚动动态页面，最后回到统一筛选、排序和编号下载流程。

## 当前能力

- 输入网页地址，由 Electron 主进程直接读取公开网页的静态 HTML
- 提取 `<img>`、`srcset`、部分懒加载地址、页面元信息和行内背景图
- 将同一 `img` / `picture` / 明确图片链接中的多个尺寸归为一个图片条目
- 6 路并发流式探测候选图片真实尺寸，不受渲染进程 CORS 限制
- 卡片显示真实尺寸、原图可信度和集中阈值控制的小图提示
- 显示缩略图并按格式筛选，支持小/中/大三档、大图预览和拖动排序
- 使用 `WebContentsView` 打开动态网页，使用独立持久化 Session 保存 Cookie
- 右键图片立即按选择顺序加入；再次右键同一图片即取消
- 在隔离世界中拖出矩形框选当前可见图片，按从上到下、同行从左到右的顺序加入
- 框选会忽略已采集的重复地址，但不会反向取消已有条目
- 以约 80% 视口高度逐步自动滚动；页面稳定、手动停止或达到最大次数时结束
- 自动滚动参数可调整并持久化，滚动本身不会自动采集图片
- 验证右键图片的 `srcURL` 和链接候选，优先采用实际尺寸更大的有效图片
- 抓取完成后默认全部勾选，筛选和重新渲染不会丢失选择状态
- 记住上一次使用的普通 Windows 保存目录
- 从目录最大纯数字图片编号之后继续，支持手动起始编号
- 由主进程以 4 路并发、每张最多 3 次的方式流式下载
- 根据响应 Content-Type 优先保留实际图片格式
- 下载失败后可选择保留空号或压缩为连续编号

> 当前版本不做内容 Hash 去重；跨域 iframe 内部图片也不在主页面框选范围内。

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
│   │   ├── browser-assist.cjs   # 隔离世界框选、视觉排序和受控自动滚动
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
