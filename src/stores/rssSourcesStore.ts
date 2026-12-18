import { create } from 'zustand';

import {
  RSS_SOURCE_LIMIT,
  createEmptyRssSource,
  isValidRssSourceUrl,
  loadRssSources,
  saveRssSources,
  type RssSource,
  type RssSourceDraft,
} from '@/services/rssSources';
import { updateRssBookOriginUrl } from '@/services/rssToBook';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 订阅源。
 *
 * 管理页与订阅页共享同一份数据，改完立即生效；
 * 订阅源地址相同视为同一个源，导入时自动跳过。
 *
 * 读取失败时 loaded 保持 false 且禁止任何写入，避免把空数组
 * 当成真实数据覆盖订阅源；写盘失败会向上抛错，由页面提示用户。
 */

export interface RssSourcesState {
  sources: RssSource[];
  loaded: boolean;
  /** 首次读取失败的原因；不为 null 时禁止修改 */
  loadError: string | null;
  /** 返回是否成功加载；失败时 loaded 仍为 false */
  load: () => Promise<boolean>;
  /** 新增订阅源；已达上限或地址重复时返回 null */
  addSource: (draft: RssSourceDraft) => Promise<RssSource | null>;
  /** 更新订阅源；地址非法、与其它源重复或源已不存在时返回 false */
  updateSource: (id: string, draft: RssSourceDraft) => Promise<boolean>;
  removeSource: (id: string) => Promise<void>;
  setSourceEnabled: (id: string, enabled: boolean) => Promise<void>;
  moveSource: (id: string, direction: -1 | 1) => Promise<void>;
  /** 批量导入，返回真正新增的条数 */
  importSources: (drafts: readonly RssSourceDraft[]) => Promise<number>;
}

let persistChain: Promise<void> = Promise.resolve();
let mutationChain: Promise<unknown> = Promise.resolve();
let loadPromise: Promise<boolean> | null = null;

/**
 * 串行写盘：连续启停/排序时，后一次快照要等前一次落盘后再写，
 * 否则两个异步写交错，重启后可能读到中间状态。
 */
function persistSources(sources: readonly RssSource[]): Promise<void> {
  const snapshot = [...sources];
  const run = persistChain.then(() => saveRssSources(snapshot));

  persistChain = run.catch(() => undefined);

  return run;
}

/** 所有修改串行执行，写盘失败时回滚内存快照 */
function enqueueMutation<T>(task: () => Promise<T>): Promise<T> {
  const next = mutationChain.then(task);

  mutationChain = next.then(
    () => undefined,
    () => undefined,
  );

  return next;
}

function normalizeDraft(draft: RssSourceDraft): RssSourceDraft {
  return {
    ...draft,
    sourceUrl: draft.sourceUrl.trim().slice(0, 2000),
    sourceName: (draft.sourceName.trim() || draft.sourceUrl.trim()).slice(0, 80),
    sourceIcon: draft.sourceIcon.trim().slice(0, 2000),
    sourceGroup: draft.sourceGroup.trim().slice(0, 80),
    sourceComment: draft.sourceComment.trim().slice(0, 400),
    variableComment: draft.variableComment.trim().slice(0, 2000),
    sortUrl: draft.sortUrl.trim().slice(0, 2000),
    ruleArticles: draft.ruleArticles.trim().slice(0, 4000),
    ruleNextPage: draft.ruleNextPage.trim().slice(0, 4000),
    ruleTitle: draft.ruleTitle.trim().slice(0, 4000),
    rulePubDate: draft.rulePubDate.trim().slice(0, 4000),
    ruleDescription: draft.ruleDescription.trim().slice(0, 4000),
    ruleImage: draft.ruleImage.trim().slice(0, 4000),
    ruleLink: draft.ruleLink.trim().slice(0, 4000),
    ruleContent: draft.ruleContent.trim().slice(0, 4000),
    charset: draft.charset.trim().slice(0, 40),
    jsLib: draft.jsLib.slice(0, 200_000),
    header: draft.header,
    type: draft.type,
    singleUrl: draft.singleUrl,
    enabled: draft.enabled,
  };
}

function toSource(draft: RssSourceDraft, order: number): RssSource {
  const normalized = normalizeDraft(draft);

  return {
    ...createEmptyRssSource(),
    ...normalized,
    sourceName: normalized.sourceName || normalized.sourceUrl,
    enabled: normalized.enabled ?? true,
    order,
  };
}

export const useRssSourcesStore = create<RssSourcesState>((set, get) => {
  const ensureLoaded = async (): Promise<void> => {
    if (get().loaded) {
      return;
    }

    if (!(await get().load())) {
      throw new Error(get().loadError ?? '订阅源读取失败，暂时不能修改');
    }
  };

  const persistOrRollback = async (
    previous: readonly RssSource[],
    next: readonly RssSource[],
  ): Promise<void> => {
    set({ sources: [...next] });

    try {
      await persistSources(next);
    } catch (error) {
      set({ sources: [...previous] });
      throw error;
    }
  };

  return {
    sources: [],
    loaded: false,
    loadError: null,

    load: async () => {
      if (get().loaded) {
        return true;
      }

      if (loadPromise) {
        return loadPromise;
      }

      loadPromise = (async () => {
        try {
          const sources = await loadRssSources();
          set({ sources, loaded: true, loadError: null });

          return true;
        } catch (error) {
          set({ loaded: false, loadError: getErrorMessage(error) });

          return false;
        }
      })();

      try {
        return await loadPromise;
      } finally {
        loadPromise = null;
      }
    },

    addSource: (draft) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;
        const normalized = normalizeDraft(draft);

        if (!isValidRssSourceUrl(normalized.sourceUrl)) {
          return null;
        }

        if (
          previous.length >= RSS_SOURCE_LIMIT ||
          previous.some((source) => source.sourceUrl === normalized.sourceUrl)
        ) {
          return null;
        }

        const next = toSource(normalized, previous.length);
        const sources = [...previous, next];

        await persistOrRollback(previous, sources);

        return next;
      }),

    updateSource: (id, draft) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;

        if (!previous.some((source) => source.id === id)) {
          return false;
        }

        const normalized = normalizeDraft(draft);
        const duplicated = previous.some(
          (source) => source.id !== id && source.sourceUrl === normalized.sourceUrl,
        );

        if (!isValidRssSourceUrl(normalized.sourceUrl) || duplicated) {
          return false;
        }

        const sources = previous.map((source) =>
          source.id === id
            ? {
                ...source,
                ...normalized,
                sourceName: normalized.sourceName || normalized.sourceUrl,
                enabled: normalized.enabled ?? source.enabled,
              }
            : source,
        );

        // 地址变化时把已转书籍的 origin_url 一起迁走，否则旧书会永久断链、
        // 再次转书还会按新地址建出第二本书。
        const current = previous.find((source) => source.id === id);
        const renamedFrom =
          current && current.sourceUrl !== normalized.sourceUrl ? current.sourceUrl : null;

        if (renamedFrom) {
          await updateRssBookOriginUrl(renamedFrom, normalized.sourceUrl);
        }

        try {
          await persistOrRollback(previous, sources);
        } catch (error) {
          // 写盘失败时把书籍绑定回滚到旧地址，避免源与书两边不一致
          if (renamedFrom) {
            await updateRssBookOriginUrl(normalized.sourceUrl, renamedFrom).catch(() => undefined);
          }

          throw error;
        }

        return true;
      }),

    removeSource: (id) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;
        const remaining = previous.filter((source) => source.id !== id);

        if (remaining.length === previous.length) {
          return;
        }

        const sources = remaining.map((source, index) => ({ ...source, order: index }));

        await persistOrRollback(previous, sources);
      }),

    setSourceEnabled: (id, enabled) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;

        if (!previous.some((source) => source.id === id)) {
          return;
        }

        const sources = previous.map((source) =>
          source.id === id ? { ...source, enabled } : source,
        );

        await persistOrRollback(previous, sources);
      }),

    moveSource: (id, direction) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;
        const sources = [...previous];
        const index = sources.findIndex((source) => source.id === id);
        const target = index + direction;

        if (index < 0 || target < 0 || target >= sources.length) {
          return;
        }

        const [moved] = sources.splice(index, 1);
        sources.splice(target, 0, moved);

        const reordered = sources.map((source, position) => ({ ...source, order: position }));

        await persistOrRollback(previous, reordered);
      }),

    importSources: (drafts) =>
      enqueueMutation(async () => {
        await ensureLoaded();

        const previous = get().sources;
        const existing = new Set(previous.map((source) => source.sourceUrl));
        const additions: RssSource[] = [];

        drafts.forEach((draft) => {
          if (previous.length + additions.length >= RSS_SOURCE_LIMIT) {
            return;
          }

          const normalized = normalizeDraft(draft);

          if (!isValidRssSourceUrl(normalized.sourceUrl) || existing.has(normalized.sourceUrl)) {
            return;
          }

          existing.add(normalized.sourceUrl);
          additions.push(toSource(normalized, previous.length + additions.length));
        });

        if (additions.length === 0) {
          return 0;
        }

        const sources = [...previous, ...additions];

        await persistOrRollback(previous, sources);

        return additions.length;
      }),
  };
});
