import { useRouter } from 'expo-router';
import { useEffect, useState } from 'react';

import { hasRuleBookUrl } from '@/engine/source/legadoSearch';
import { loadRelatedBooks, type RelatedBookModule } from '@/services/sourceExplore';

import { BookStrip } from './BookStrip';

interface Props {
  sourceId: string;
  book: Record<string, unknown>;
}

export function RelatedBooks({ sourceId, book }: Props) {
  const router = useRouter();
  const [result, setResult] = useState<(Props & { modules: RelatedBookModule[] }) | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void loadRelatedBooks(sourceId, book, controller.signal)
      .then((modules) => {
        if (!controller.signal.aborted) setResult({ sourceId, book, modules });
      })
      .catch(() => {
        // 已删除的来源和失败的推荐不会阻塞本地书籍详情。
        if (!controller.signal.aborted) setResult(null);
      });
    return () => controller.abort();
  }, [book, sourceId]);

  if (result?.book !== book || result.sourceId !== sourceId) return null;
  return (
    <>
      {result.modules.map((module, index) => (
        <BookStrip
          key={`${module.key}:${index}`}
          title={module.title}
          books={module.books}
          canOpen={hasRuleBookUrl}
          onOpen={(item) => {
            if (hasRuleBookUrl(item))
              router.push({
                pathname: '/source/preview',
                params: { sourceId, bookUrl: item.bookUrl, title: item.name, bookType: item.type },
              });
          }}
        />
      ))}
    </>
  );
}
