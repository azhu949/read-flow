import type { Chapter } from '@/domain';

export interface CatalogListItem {
  key: string;
  kind: 'volume' | 'chapter';
  title: string;
  subtitle: string | null;
  chapterIndex: number | null;
  cached: boolean;
  level: number;
  hasChildren: boolean;
}

/** 只增加展示行。章节始终以原数组序号跳转，折叠和搜索都不重排正文。 */
export function buildCatalogItems(
  chapters: readonly Chapter[],
  showOnlineVolumes = true,
): CatalogListItem[] {
  const items: CatalogListItem[] = [];
  let currentVolume: string | null = null;
  const heading = (key: string, title: string, level: number) => {
    items.push({
      key,
      kind: 'volume',
      title,
      subtitle: null,
      chapterIndex: null,
      cached: false,
      level,
      hasChildren: false,
    });
  };
  chapters.forEach((chapter, index) => {
    if (showOnlineVolumes && chapter.volume && chapter.volume !== currentVolume) {
      currentVolume = chapter.volume;
      heading('volume-' + index, chapter.volume, 0);
    }
    const level = chapter.tocLevel ?? 0;
    const headings = chapter.tocHeadings ?? [];
    headings.forEach((title, i) =>
      heading('heading-' + index + '-' + i, title, Math.max(0, level - headings.length + i)),
    );
    const parts = [`第 ${index + 1} 章`];
    if (chapter.chapterUpdatedAt) parts.push(chapter.chapterUpdatedAt);
    items.push({
      key: chapter.id,
      kind: 'chapter',
      title: chapter.title,
      subtitle: parts.join(' · '),
      chapterIndex: index,
      cached: chapter.isCached,
      level,
      hasChildren: false,
    });
  });
  for (let i = 0; i < items.length - 1; i++)
    items[i].hasChildren = items[i + 1].level > items[i].level;
  return items;
}

export function filterCatalogItems(
  items: CatalogListItem[],
  collapsed: ReadonlySet<string>,
  query: string,
  descending = false,
): CatalogListItem[] {
  // 搜索和倒序以章节为单位，临时展开全部，恢复正序后保留原来的折叠选择。
  if (query || descending) {
    const matches = items.filter(
      (item) => item.kind === 'chapter' && item.title.toLowerCase().includes(query),
    );
    return descending ? matches.reverse() : matches;
  }
  if (!collapsed.size) return items;
  let hiddenBelow = Infinity;
  return items.filter((item) => {
    if (item.level > hiddenBelow) return false;
    hiddenBelow = item.hasChildren && collapsed.has(item.key) ? item.level : Infinity;
    return true;
  });
}

export function toggleCatalogBranch(current: ReadonlySet<string>, key: string): Set<string> {
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
