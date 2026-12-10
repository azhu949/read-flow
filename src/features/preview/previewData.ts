/**
 * 书城与书源页面的 UI 预览数据。
 *
 * 仅用于界面演示，不写入数据库，也不进入 Zustand 的业务状态。
 * 书架与首页已经切换到真实数据，不再使用这里的书籍数据。
 */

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
