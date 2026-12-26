import type { BookSource } from '@/domain';
import { classifyExploreEntry, type ExploreEntry } from '@/engine/source/legadoExplore';
import type { SourceSearchBook } from '@/engine/source/legadoSearch';
import { getErrorMessage } from '@/utils/errors';

import { homepageModuleId, type HomepageCustomModuleRef } from './homepageCustomSets';
import { loadExploreBooks, loadExploreEntries } from './sourceExplore';

export interface HomepageSection {
  id: string;
  sourceName: string;
  title: string;
  books: SourceSearchBook[];
  error?: string;
}

/** 旧版还允许加入普通发现分类，按标题找回。不能按 URL 匹配，多个模块可能同址。 */
export function homepageEntryKey(entry: ExploreEntry) {
  return entry.homepage?.key.trim() || entry.title.trim();
}

/** 同源模块串行复用分类和会话，不同书源最多同时加载三个。各区块独立交付。 */
export async function loadHomepageSections(
  modules: readonly HomepageCustomModuleRef[],
  sources: readonly BookSource[],
  signal: AbortSignal,
  onSection: (section: HomepageSection) => void,
): Promise<void> {
  const available = new Map(
    sources
      .filter((source) => source.enabled && source.enabledExplore)
      .map((source) => [source.id, source]),
  );
  const groups = new Map<string, HomepageCustomModuleRef[]>();
  for (const ref of modules) {
    const group = groups.get(ref.sourceId) ?? [];
    group.push(ref);
    groups.set(ref.sourceId, group);
  }
  const queue = groups.entries();
  async function worker() {
    for (const [sourceId, refs] of queue) {
      if (signal.aborted) return;
      const source = available.get(sourceId);
      const entries = new Map<string, ExploreEntry>();
      let sourceError: string | undefined;
      if (source) {
        try {
          for (const entry of await loadExploreEntries(sourceId, { signal })) {
            if (classifyExploreEntry(entry) !== 'category') continue;
            const key = homepageEntryKey(entry);
            if (!entries.has(key)) entries.set(key, entry);
          }
        } catch (error) {
          sourceError = getErrorMessage(error);
        }
      } else {
        sourceError = '书源不可用，请检查是否已启用发现功能';
      }

      for (const ref of refs) {
        if (signal.aborted) return;
        const entry = entries.get(ref.moduleKey);
        const section: HomepageSection = {
          id: homepageModuleId(ref),
          sourceName: source?.name ?? '书源不可用',
          title: ref.customTitle || entry?.viewText || entry?.title || ref.title || ref.moduleKey,
          books: [],
        };
        if (!entry) {
          section.error = sourceError || '书源已不再提供此模块，可在合集管理中移除';
        } else {
          try {
            const result = await loadExploreBooks(sourceId, entry, signal);
            section.books = result.books;
          } catch (error) {
            section.error = getErrorMessage(error);
          }
        }
        if (!signal.aborted) onSection(section);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, groups.size) }, worker));
}
