# ReadFlow

ReadFlow 是一款面向 iPhone 的阅读应用，兼容 Legado（阅读）书源规则，并提供 iOS 原生风格的阅读体验。支持在线搜书与阅读、本地 TXT / EPUB 阅读、RSS 订阅和语音朗读，阅读数据保存在本机。

## 功能特性

### 书架

- 网格与列表视图，支持分组、自动分组、排序、搜索与批量操作
- 启动时检查更新，并可自动缓存新章节
- 整本离线缓存，离线书籍可导出为 TXT
- 书籍信息可编辑，支持整本换源与批量换源

### 书城

- 多书源并发搜索，结果陆续展示，同名书籍自动聚合
- 发现分类按多书源聚合展示
- 支持搜索历史、结果缓存与筛选，可通过书籍链接导入

### 书源管理

- 兼容 Legado 书源规则：CSS、XPath、JSONPath、正则与 JavaScript
- 支持文件、剪贴板、网络地址与扫码导入，可生成二维码分享
- 提供测源、订阅、分组、排序、规则编辑与调试工具

### 阅读器

- 上下滚动、普通翻页、仿真翻页、覆盖翻页四种阅读模式
- 字号、行距、字体、主题、背景图与中文排版可调
- 支持书签、划线、替换净化、段评与本章说
- 支持系统语音、Edge 在线语音与自定义 HTTP TTS 朗读，可后台播放

### 本地阅读与 RSS

- 导入 TXT 与 EPUB，保留 EPUB 原书排版，TXT 可按规则重新分章
- RSS 订阅源管理、文章阅读与收藏，文章可转为书籍阅读

### 数据

- 本地备份与恢复，兼容 Legado 备份格式
- WebDAV 同步
- 书籍导出与书单导入导出

## 技术栈

- Expo SDK 58、React Native 0.88、React 19
- TypeScript（strict 模式）
- Expo Router（文件路由）
- Zustand（状态管理）
- expo-sqlite（本地存储与迁移）
- Zod（数据校验）
- React Native Reanimated 与 Gesture Handler（手势和动画）
- React Native WebView（正文排版渲染）
- @expo/ui（原生 SwiftUI 组件）
- Lucide React Native（图标）

## 快速开始

环境要求：Node.js 22 LTS、npm 10+，以及 iPhone 上的 Expo Go。

```bash
npm install
npx expo start
```

用 iPhone 相机扫描终端中的二维码，即可通过 Expo Go 打开应用。

构建原生安装包需要 macOS 与 Xcode：

```bash
npx expo prebuild --platform ios
npx expo run:ios
```

## 常用命令

```bash
npm run typecheck     # TypeScript 类型检查
npm run lint          # ESLint 检查
npm run lint:fix      # ESLint 自动修复
npm run format        # Prettier 格式化
npm run format:check  # Prettier 校验
npm run verify        # 类型检查与 ESLint
```

## 目录结构

```text
app/                 Expo Router 路由（书架、书城、书源、我的四个 Tab 与二级页面）
src/
  components/ui/     通用 UI 组件
  features/          业务模块（书架、书城、书源、阅读器、本地书籍等）
  engine/            书源引擎（规则解析、脚本运行时、网络请求）
  database/          SQLite 连接、表结构、迁移与 Repository
  domain/            领域模型与校验
  services/          应用服务层
  stores/            Zustand 状态
  hooks/             通用 Hook
  theme/             设计系统 Token 与 Provider
  types/             通用类型
  utils/             错误处理、格式化等工具
modules/             本地原生模块
assets/              图片、图标、字体与音效
```

## 许可证

本项目基于 [MIT 许可证](LICENSE) 开源。
