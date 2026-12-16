import { create } from 'zustand';

/**
 * 书架后台更新状态。
 *
 * 启动自动更新完成后递增 refreshTick，书架页据此在当前页面内重新查询，
 * 让新章角标与更新后的目录及时出现。
 */
export interface BookshelfUpdateState {
  refreshTick: number;
  bumpRefreshTick: () => void;
}

export const useBookshelfUpdateStore = create<BookshelfUpdateState>((set) => ({
  refreshTick: 0,
  bumpRefreshTick: () => set((state) => ({ refreshTick: state.refreshTick + 1 })),
}));
