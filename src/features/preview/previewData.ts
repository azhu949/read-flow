/**
 * Phase 1 UI 预览数据。
 *
 * 这些数据仅用于界面演示，与真实数据层完全分离：
 * - 不写入数据库，不经过 Repository
 * - 不进入 Zustand 的业务状态
 * - 第二阶段接入真实书架与书源后整体删除
 */

export interface PreviewBook {
  id: string;
  title: string;
  author: string;
  /** 封面占位配色索引 */
  toneIndex: number;
  /** 0 到 1 的阅读进度 */
  progress: number;
  chapterTitle: string;
  totalChapters: number;
  updatedAt: number;
}

const minute = 60 * 1000;
const hour = 60 * minute;
const day = 24 * hour;

export const previewRecentBooks: readonly PreviewBook[] = [
  {
    id: 'preview-book-1',
    title: '山海旧闻录',
    author: '沈砚',
    toneIndex: 0,
    progress: 0.42,
    chapterTitle: '第十二章 雾里的灯',
    totalChapters: 128,
    updatedAt: Date.now() - 12 * minute,
  },
  {
    id: 'preview-book-2',
    title: '长夜书简',
    author: '周衍之',
    toneIndex: 3,
    progress: 0.78,
    chapterTitle: '第四十六章 归途',
    totalChapters: 96,
    updatedAt: Date.now() - 5 * hour,
  },
  {
    id: 'preview-book-3',
    title: '北境航线',
    author: '林停舟',
    toneIndex: 1,
    progress: 0.15,
    chapterTitle: '第三章 冰原之上',
    totalChapters: 210,
    updatedAt: Date.now() - 2 * day,
  },
];

export const previewRecentBooksAdded: readonly PreviewBook[] = [
  {
    id: 'preview-book-4',
    title: '旧城咖啡馆',
    author: '许清和',
    toneIndex: 2,
    progress: 0,
    chapterTitle: '第一章 雨天的客人',
    totalChapters: 64,
    updatedAt: Date.now() - 3 * hour,
  },
  {
    id: 'preview-book-5',
    title: '星图残卷',
    author: '顾南舟',
    toneIndex: 5,
    progress: 0,
    chapterTitle: '第一章 观星者',
    totalChapters: 152,
    updatedAt: Date.now() - 8 * hour,
  },
  {
    id: 'preview-book-6',
    title: '风起长安',
    author: '白鹭洲',
    toneIndex: 4,
    progress: 0,
    chapterTitle: '第一章 入城',
    totalChapters: 188,
    updatedAt: Date.now() - 1 * day,
  },
];

/** 书架预览数据，最近阅读优先 */
export const previewBookshelfBooks: readonly PreviewBook[] = [
  ...previewRecentBooks,
  ...previewRecentBooksAdded,
];

export interface PreviewSource {
  id: string;
  name: string;
  url: string;
  group: string;
  enabled: boolean;
}

export const previewSources: readonly PreviewSource[] = [
  {
    id: 'preview-source-1',
    name: '示例书源 · 综合',
    url: 'example.com',
    group: '综合',
    enabled: true,
  },
  {
    id: 'preview-source-2',
    name: '示例书源 · 玄幻',
    url: 'example.org',
    group: '玄幻',
    enabled: true,
  },
  {
    id: 'preview-source-3',
    name: '示例书源 · 都市',
    url: 'example.net',
    group: '都市',
    enabled: false,
  },
  {
    id: 'preview-source-4',
    name: '示例书源 · 出版',
    url: 'example.cn',
    group: '出版',
    enabled: true,
  },
];

export const previewSourceGroups: readonly string[] = ['综合', '玄幻', '都市', '出版'];

export const previewBookCategories: readonly string[] = [
  '玄幻',
  '都市',
  '历史',
  '科幻',
  '悬疑',
  '言情',
  '武侠',
  '出版',
];
