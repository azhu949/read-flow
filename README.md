# ReadFlow

面向 iPhone 的阅读应用，核心目标是尽可能兼容 Legado 书源生态，并提供 iOS 原生风格的阅读体验。

当前进度：**Phase 6 高级阅读器**。

## 技术栈

- Expo SDK 58 + React Native 0.88 + React 19
- TypeScript strict
- Expo Router（文件路由）
- Zustand（状态管理）
- expo-sqlite（本地数据库 + Migration）
- Zod（数据校验）
- React Native Reanimated / Gesture Handler
- Lucide React Native（图标）

## 快速开始

```bash
npm install
npx expo start
```

在 iPhone 上安装 Expo Go，扫描终端二维码即可预览。iOS 原生构建需要 macOS 与 Xcode。

## 常用命令

```bash
npm run typecheck    # TypeScript 检查
npm run lint         # ESLint
npm run lint:fix     # ESLint 自动修复
npm run format       # Prettier 格式化
npm run format:check # Prettier 校验
npm run verify       # typecheck + lint
```

## 目录结构

```
app/                 Expo Router 路由（五个 Tab 页面）
src/
  components/ui/     通用 UI 组件
  features/          业务模块（home / bookshelf / bookstore / reader / source / settings）
  database/          SQLite 连接、表结构、迁移、Repository
  domain/            领域模型与校验规则
  services/          应用服务层
  stores/            Zustand 状态
  hooks/             通用 Hook
  theme/             设计系统 Token 与 Provider
  types/             通用类型
  utils/             错误处理、格式化、ID 生成
assets/              图片、图标、字体
docs/                开发文档
.github/workflows/   CI
```

## 文档

- `docs/PROJECT_ARCHITECTURE.md`：正式技术架构文档
- `docs/DEVELOPMENT.md`：开发与调试指南
- `docs/UI_GUIDELINES.md`：设计系统与 UI 规范
- `docs/DATABASE.md`：数据库结构与迁移说明
- `docs/READER_ENGINE.md`：阅读器分页、翻页与朗读实现
- `docs/FEATURE_GAP_ANALYSIS.md`：与 Legado 安卓版、legado-ios 的功能差距清单
