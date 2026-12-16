import { create } from 'zustand';

/**
 * 应用级状态：启动流程状态与临时性的界面数据。
 * 书籍、书源等业务数据一律走 Repository，不放进这里。
 */

export type BootstrapStatus = 'idle' | 'initializing' | 'ready' | 'error';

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
  removeSearchHistory: (keyword: string) => void;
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

      // 最近的排最前，重复搜索只移动位置；不设条数上限
      return { searchHistory: [value, ...state.searchHistory.filter((item) => item !== value)] };
    }),

  removeSearchHistory: (keyword) =>
    set((state) => ({
      searchHistory: state.searchHistory.filter((item) => item !== keyword),
    })),

  clearSearchHistory: () => set({ searchHistory: [] }),
}));
