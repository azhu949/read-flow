# Changelog

本文件记录 ReadFlow 的版本变更。GitHub Release 正文由 CI 从对应版本段落提取；
段落标题使用 `## [x.y.z] - YYYY-MM-DD`，小节固定为 New Features、Improvements、
Bug Fixes、What's Changed。

## [0.1.3] - 2026-12-15

### New Features

- 书源新增文件、剪贴板、地址与扫码导入
- 书源支持批量测源、订阅与规则编辑器
- 新增替换净化规则，支持查看本章命中情况
- 新增高亮标签规则与词典划词查询
- 新增 TXT 目录规则，支持已导入书籍重新分章
- 新增 RSS 订阅，支持订阅源管理与转书籍阅读
- 支持 Legado 兼容备份恢复与 WebDAV 同步，并支持导出书籍
- 新增存储管理，统计占用并支持清理与数据库压缩
- 新增网络设置，支持全局 UA、请求超时与搜索并发

### Improvements

- RSS 支持脚本 rest 与分页参数替换，同步按发布时间过滤旧文章
- 改订阅地址时同步迁移书籍绑定，收藏正文拆分存储
- 书源列表与规则编辑器交互优化

### Bug Fixes

- 修复空订阅源建出 0 章书籍、建书失败未回滚的问题
- 修复 Atom 链接识别与正文重复抓取等问题

### What's Changed

- 完整变更对比：https://github.com/azhu949/read-flow/compare/v0.1.2...v0.1.3

## [0.1.2] - 2026-12-13

### New Features

- 朗读新增 HTTP TTS 音源，支持接入自定义在线语音接口
- 新增独立朗读面板，集中管理朗读播放与参数设置
- 书城搜索结果支持排序，可按需切换结果顺序

### Improvements

- 统一书城与阅读器的目录抽屉样式与交互
- 阅读器目录新增滚动位置标尺，长目录定位更直观

### Bug Fixes

- 无

### What's Changed

- 完整变更对比：https://github.com/azhu949/read-flow/compare/v0.1.0...v0.1.2
