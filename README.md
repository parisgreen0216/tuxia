# 图匣 · Page Image Folders

图匣是一个面向 Windows 的网页图片采集、筛选与下载桌面工具。

当前版本是第一阶段桌面基线：原有网页界面运行在 Electron 主窗口中，继续保留现有静态 HTML 抓取、缩略图筛选和 ZIP 下载能力。

## 当前能力

- 输入网页地址，通过当前 AllOrigins 方式读取静态 HTML
- 提取 `<img>`、`srcset`、部分懒加载地址、页面元信息和行内背景图
- 显示缩略图并按格式筛选
- 手动勾选图片，筛选和重新渲染不会丢失选择状态
- 使用 JSZip 和 FileSaver 打包下载

> 动态网页、原图识别、内置浏览器、拖动排序和 Windows 文件夹直存不属于当前阶段。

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
│   │   ├── main.cjs          # Electron 主进程与窗口
│   │   └── preload.cjs       # 主进程与渲染进程的安全边界
│   └── renderer/
│       ├── app.js            # 渲染进程流程编排
│       ├── collector.js      # 网页读取与图片地址采集
│       ├── downloader.js     # 当前 ZIP 下载逻辑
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
