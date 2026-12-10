import type { LucideIcon } from 'lucide-react-native';
import { Pressable } from 'react-native';

import { useAppTheme } from '@/theme';

interface IconButtonProps {
  icon: LucideIcon;
  /** 无障碍标签，同时作为提示文案 */
  label: string;
  onPress: () => void;
  active?: boolean;
  size?: number;
}

/**
 * 圆形图标按钮，用于页面顶部的搜索、排序等入口。
 */
export function IconButton({ icon, label, onPress, active = false, size = 36 }: IconButtonProps) {
  const theme = useAppTheme();
  const Icon = icon;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={6}
      style={({ pressed }) => ({
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: size / 2,
        backgroundColor: active ? theme.colors.accentSoft : theme.colors.fill,
        opacity: pressed ? 0.6 : 1,
      })}
    >
      <Icon
        size={Math.round(size * 0.52)}
        color={active ? theme.colors.accent : theme.colors.label}
        strokeWidth={2.1}
      />
    </Pressable>
  );
}
