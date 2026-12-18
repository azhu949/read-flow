import { Host, ProgressView } from '@expo/ui/swift-ui';
import { frame, progressViewStyle, tint } from '@expo/ui/swift-ui/modifiers';
import { StyleSheet } from 'react-native';

import { useAppTheme } from '@/theme';

interface ProgressBarProps {
  /** 0 到 1 之间的进度 */
  ratio: number;
  height?: number;
}

/**
 * iOS 进度条，使用 SwiftUI 原生 ProgressView 的线性样式。
 */
export function ProgressBar({ ratio, height = 4 }: ProgressBarProps) {
  const theme = useAppTheme();
  const clamped = Math.min(1, Math.max(0, ratio));

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={theme.scheme}
      seedColor={theme.colors.accent}
      style={styles.host}
    >
      <ProgressView
        value={clamped}
        modifiers={[
          progressViewStyle('linear'),
          tint(theme.colors.accent),
          frame({ height }),
          frame({ maxWidth: Infinity }),
        ]}
      />
    </Host>
  );
}

const styles = StyleSheet.create({
  host: {
    width: '100%',
  },
});
