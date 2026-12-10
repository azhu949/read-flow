import { create } from 'zustand';

/**
 * 应用级状态：启动流程状态与临时性的界面数据。
 * 书籍、书源等业务数据一律走 Repository，不放进这里。
 */

export type BootstrapStatus = 'idle' | 'initializing' | 'ready' | 'error';

export const MAX_SEARCH_HISTORY = 10;

export interface DatabaseInfo {
  version: number;
  tableCount: number;
}

export interface AppState {
  bootstrapStatus: BootstrapStatus;
  bootstrapError: string | null;
  /** 初始化完成后的数据库摘要，供设置页展示 */
  databaseInfo: DatabaseInfo | null;
  /** 书城搜索历史，持久化在 app_settings 中 */
  searchHistory: string[];
  setBootstrapStatus: (status: BootstrapStatus) => void;
  setBootstrapError: (message: string | null) => void;
  setDatabaseInfo: (info: DatabaseInfo | null) => void;
  setSearchHistory: (history: string[]) => void;
  addSearchHistory: (keyword: string) => void;
  clearSearchHistory: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  bootstrapStatus: 'idle',
  bootstrapError: null,
  databaseInfo: null,
  searchHistory: [],

  setBootstrapStatus: (bootstrapStatus) => set({ bootstrapStatus }),
  setBootstrapError: (bootstrapError) => set({ bootstrapError }),
  setDatabaseInfo: (databaseInfo) => set({ databaseInfo }),
  setSearchHistory: (searchHistory) => set({ searchHistory }),

  addSearchHistory: (keyword) =>
    set((state) => {
      const value = keyword.trim();

      if (!value) {
        return {};
      }

      const next = [value, ...state.searchHistory.filter((item) => item !== value)];
      return { searchHistory: next.slice(0, MAX_SEARCH_HISTORY) };
    }),

  clearSearchHistory: () => set({ searchHistory: [] }),
}));
