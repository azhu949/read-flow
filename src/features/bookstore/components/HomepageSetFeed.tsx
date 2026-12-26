import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Spinner } from '@/components/ui/Spinner';
import type { BookSource } from '@/domain';
import { hasRuleBookUrl, type SourceSearchBook } from '@/engine/source/legadoSearch';
import { BookStrip } from '@/features/book/components/BookStrip';
import {
  homepageModuleId,
  type HomepageCustomModuleRef,
  type HomepageCustomSet,
} from '@/services/homepageCustomSets';
import { loadHomepageSections, type HomepageSection } from '@/services/homepageSetFeed';
import { useAppTheme } from '@/theme';

const BATCH_SIZE = 6;

interface Props {
  set: HomepageCustomSet;
  sources: BookSource[];
  onOpen: (sourceId: string, book: SourceSearchBook) => void;
}

/** 只取当前批次的模块，按引用顺序占位。慢源和失败项不会阻塞其它书单。 */
export function HomepageSetFeed({ set, sources, onOpen }: Props) {
  const theme = useAppTheme();
  const [sections, setSections] = useState(new Map<string, HomepageSection>());
  const [limit, setLimit] = useState(BATCH_SIZE);
  const [pending, setPending] = useState(true);
  const limitRef = useRef(BATCH_SIZE);
  const controller = useRef<AbortController | null>(null);
  const modulesRef = useRef(set.modules);
  const moduleSignature = set.modules
    .map((ref) => `${homepageModuleId(ref)}:${ref.title ?? ''}:${ref.customTitle ?? ''}`)
    .join('|');

  useEffect(() => {
    modulesRef.current = set.modules;
  }, [moduleSignature, set.modules]);

  const load = useCallback(
    (refs: HomepageCustomModuleRef[], reset = false) => {
      controller.current?.abort();
      const request = new AbortController();
      controller.current = request;
      setPending(true);
      setSections((current) => {
        if (reset) return new Map();
        const next = new Map(current);
        for (const ref of refs) next.delete(homepageModuleId(ref));
        return next;
      });
      void loadHomepageSections(refs, sources, request.signal, (section) => {
        setSections((current) => new Map(current).set(section.id, section));
      }).finally(() => {
        if (!request.signal.aborted) setPending(false);
      });
    },
    [sources],
  );

  useEffect(() => {
    // 聚焦返回时重新检查书源，保留已经展开的模块数；模块内容未变化时不重置已加载书单。
    const count = Math.max(BATCH_SIZE, limitRef.current);
    load(modulesRef.current.slice(0, count), true);
    return () => controller.current?.abort();
  }, [load, moduleSignature]);

  const more = () => {
    const next = limit + BATCH_SIZE;
    limitRef.current = next;
    setLimit(next);
    load(set.modules.slice(limit, next));
  };

  return (
    <FlatList
      style={{ flex: 1 }}
      data={set.modules.slice(0, limit)}
      keyExtractor={homepageModuleId}
      contentContainerStyle={{ paddingBottom: theme.spacing.huge }}
      renderItem={({ item }) => {
        const section = sections.get(homepageModuleId(item));
        const title = section?.title || item.customTitle || item.title || item.moduleKey;
        if (section?.books.length) {
          return (
            <BookStrip
              title={title}
              subtitle={section.sourceName}
              books={section.books}
              canOpen={hasRuleBookUrl}
              onOpen={(book) => onOpen(item.sourceId, book)}
            />
          );
        }
        return (
          <View style={{ marginTop: theme.layout.sectionGap, gap: theme.spacing.sm }}>
            <AppText variant="title3" accessibilityRole="header">
              {title}
            </AppText>
            {section ? (
              <>
                <AppText variant="footnote" color="secondaryLabel">
                  {section.sourceName} · {section.error || '暂无书籍'}
                </AppText>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`重新加载${title}`}
                  disabled={pending}
                  onPress={() => load([item])}
                  style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' }}
                >
                  <AppText color={pending ? 'tertiaryLabel' : 'accent'} variant="subheadline">
                    重试
                  </AppText>
                </Pressable>
              </>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: theme.spacing.sm }}>
                <Spinner color={theme.colors.secondaryLabel} />
                <AppText variant="footnote" color="secondaryLabel">
                  正在加载书单
                </AppText>
              </View>
            )}
          </View>
        );
      }}
      ListFooterComponent={
        limit < set.modules.length ? (
          <Pressable
            accessibilityRole="button"
            disabled={pending}
            onPress={more}
            style={{
              marginTop: theme.spacing.lg,
              alignItems: 'center',
              justifyContent: 'center',
              minHeight: 44,
            }}
          >
            <AppText color={pending ? 'tertiaryLabel' : 'accent'} variant="body">
              加载更多模块（{limit}/{set.modules.length}）
            </AppText>
          </Pressable>
        ) : undefined
      }
    />
  );
}
