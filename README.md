# 图匣 · Page Image Folders

图匣是一个面向 Windows 的网页图片采集、筛选与下载桌面工具。

当前版本是第三阶段桌面基线：普通抓取会按 HTML 图片元素归组候选地址，在主进程后台探测真实尺寸并优先展示当前可确认的最大版本，然后继续通过受限 IPC 保存到普通 Windows 文件夹。

## 当前能力

- 输入网页地址，通过当前 AllOrigins 方式读取静态 HTML
- 提取 `<img>`、`srcset`、部分懒加载地址、页面元信息和行内背景图
- 将同一 `img` / `picture` / 明确图片链接中的多个尺寸归为一个图片条目
- 6 路并发流式探测候选图片真实尺寸，不受渲染进程 CORS 限制
- 卡片显示真实尺寸、原图可信度和集中阈值控制的小图提示
- 显示缩略图并按格式筛选
- 抓取完成后默认全部勾选，筛选和重新渲染不会丢失选择状态
- 记住上一次使用的普通 Windows 保存目录
- 从目录最大纯数字图片编号之后继续，支持手动起始编号
- 由主进程以 4 路并发、每张最多 3 次的方式流式下载
- 根据响应 Content-Type 优先保留实际图片格式
- 下载失败后可选择保留空号或压缩为连续编号

> 动态脚本网页、内容 Hash 去重、内置浏览器和拖动排序不属于当前阶段。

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

## 项目结构

```text
tuxia/
├── src/
│   ├── main/
│   │   ├── main.cjs             # Electron 主进程、窗口和受限 IPC
│   │   ├── preload.cjs          # 主进程与渲染进程的安全边界
│   │   ├── download-manager.cjs # 流式并发下载和失败处理
│   │   ├── image-probe.cjs      # 候选图片流式尺寸探测
│   │   ├── numbering.cjs        # 目录扫描、格式和编号规则
│   │   └── settings.cjs         # 上次保存目录的简单配置
│   └── renderer/
│       ├── app.js            # 渲染进程流程编排
│       ├── collector.js      # 网页读取与图片地址采集
│       ├── candidate-utils.js # srcset、候选选择和可信度
│       ├── image-probe.js    # 尺寸探测 IPC 封装
│       ├── downloader.js     # 受限桌面下载接口封装
│       ├── image-model.js    # 统一图片数据模型
│       ├── image-queue.js    # 图片队列、选择和顺序状态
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
