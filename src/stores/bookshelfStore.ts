import { create } from 'zustand';

import { queueBookshelfPreferencesSave } from '@/services/preferences';
import type { BookSortKey } from '@/types';

/**
 * 书架界面偏好。只保存视图状态，不保存书籍数据本身。
 */

export type BookshelfViewMode = 'grid' | 'list';

export type BookshelfSortKey = BookSortKey;

export const BOOKSHELF_SORT_LABELS: Record<BookshelfSortKey, string> = {
  lastReadAt: '最近阅读',
  addedAt: '最近添加',
  title: '书名',
  author: '作者',
};

export const BOOKSHELF_SORT_ORDER: readonly BookshelfSortKey[] = [
  'lastReadAt',
  'addedAt',
  'title',
  'author',
];

/** 表示不按分组筛选 */
export const BOOKSHELF_GROUP_ALL = 'all';

export interface BookshelfState {
  viewMode: BookshelfViewMode;
  sortKey: BookshelfSortKey;
  activeGroupId: string;
  keyword: string;
  /** 只看收藏书籍 */
  favoriteOnly: boolean;
  setViewMode: (mode: BookshelfViewMode) => void;
  setSortKey: (key: BookshelfSortKey) => void;
  setActiveGroup: (groupId: string) => void;
  setKeyword: (keyword: string) => void;
  setFavoriteOnly: (value: boolean) => void;
  resetFilters: () => void;
}

export const useBookshelfStore = create<BookshelfState>((set) => ({
  viewMode: 'grid',
  sortKey: 'lastReadAt',
  activeGroupId: BOOKSHELF_GROUP_ALL,
  keyword: '',
  favoriteOnly: false,

  setViewMode: (viewMode) => set({ viewMode }),
  setSortKey: (sortKey) => set({ sortKey }),
  setActiveGroup: (activeGroupId) => set({ activeGroupId }),
  setKeyword: (keyword) => set({ keyword }),
  setFavoriteOnly: (favoriteOnly) => set({ favoriteOnly }),
  resetFilters: () => set({ activeGroupId: BOOKSHELF_GROUP_ALL, keyword: '', favoriteOnly: false }),
}));

/**
 * 视图模式、排序与收藏筛选变化后写入数据库。
 * 分组筛选与搜索关键词只在当前会话有效，不持久化。
 */
useBookshelfStore.subscribe((state, previous) => {
  if (
    state.viewMode === previous.viewMode &&
    state.sortKey === previous.sortKey &&
    state.favoriteOnly === previous.favoriteOnly
  ) {
    return;
  }

  queueBookshelfPreferencesSave({
    viewMode: state.viewMode,
    sortKey: state.sortKey,
    favoriteOnly: state.favoriteOnly,
  });
});
