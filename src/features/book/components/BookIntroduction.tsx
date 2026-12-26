import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { parseBookIntro, type IntroBook } from '@/features/book/utils/bookIntro';
import { resolveIntroBook } from '@/services/sourceIntro';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

import { BookStrip } from './BookStrip';

interface Props {
  sourceId: string | null;
  intro: string | null;
  variant?: 'footnote' | 'subheadline';
}

export function BookIntroduction({ sourceId, intro, variant = 'subheadline' }: Props) {
  const theme = useAppTheme();
  const router = useRouter();
  const model = useMemo(() => parseBookIntro(intro ?? ''), [intro]);
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState<IntroBook | null>(null);
  const pending = useRef<AbortController | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!sourceId || !model.groups.length) return;
      return () => {
        pending.current?.abort();
        pending.current = null;
        setOpening(null);
      };
    }, [sourceId, model]),
  );

  const open = async (item: IntroBook) => {
    if (!sourceId || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setOpening(item);
    try {
      const target = await resolveIntroBook(sourceId, item.id, controller.signal);
      if (!controller.signal.aborted) {
        router.push({
          pathname: '/source/preview',
          params: { sourceId, title: item.name, ...target },
        });
      }
    } catch (error) {
      if (!controller.signal.aborted) Alert.alert('无法打开书籍', getErrorMessage(error));
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setOpening(null);
      }
    }
  };
  return (
    <>
      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText variant="title3" accessibilityRole="header">
          简介
        </AppText>
        <Card style={{ marginTop: theme.spacing.md }}>
          <AppText variant={variant} color={model.text ? 'secondaryLabel' : 'tertiaryLabel'}>
            {model.text || '这本书还没有简介。'}
          </AppText>
          {model.extra ? (
            <>
              {expanded ? (
                <AppText
                  variant={variant}
                  color="secondaryLabel"
                  style={{ marginTop: theme.spacing.md }}
                >
                  {model.extra}
                </AppText>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded }}
                onPress={() => setExpanded((value) => !value)}
                style={{ minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' }}
              >
                <AppText variant="subheadline" color="accent">
                  {expanded ? '收起书籍信息' : '更多书籍信息'}
                </AppText>
              </Pressable>
            </>
          ) : null}
        </Card>
      </View>
      {sourceId
        ? model.groups.map((group, index) => (
            <BookStrip
              key={`${index}:${group.title}`}
              title={group.title}
              books={group.books}
              opening={opening}
              onOpen={open}
            />
          ))
        : null}
    </>
  );
}
