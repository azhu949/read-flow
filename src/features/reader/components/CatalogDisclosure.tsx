import { ChevronRight } from 'lucide-react-native';
import { Pressable, Text } from 'react-native';

import type { CatalogListItem } from '../utils/chapterCatalog';

/** 纯目录节点整行折叠。有正文的父章保留独立的阅读入口。 */
export function CatalogDisclosure({
  item,
  collapsed,
  color,
  onToggle,
}: {
  item: CatalogListItem;
  collapsed: boolean;
  color: string;
  onToggle: () => void;
}) {
  const group = item.kind === 'volume';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !collapsed }}
      accessibilityLabel={`${collapsed ? '展开' : '收起'}${item.title}`}
      onPress={onToggle}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: group ? 'flex-start' : 'center',
        minWidth: 44,
        minHeight: 44,
        flex: group ? 1 : undefined,
        opacity: pressed ? 0.55 : 1,
      })}
    >
      <ChevronRight
        size={18}
        color={color}
        style={{ transform: [{ rotate: collapsed ? '0deg' : '90deg' }] }}
      />
      {group ? (
        <Text
          numberOfLines={1}
          style={{ flex: 1, marginLeft: 8, color, fontSize: 14, fontWeight: '600' }}
        >
          {item.title}
        </Text>
      ) : null}
    </Pressable>
  );
}
