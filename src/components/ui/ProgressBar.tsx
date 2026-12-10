import { StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';

interface ProgressBarProps {
  /** 0 到 1 之间的进度 */
  ratio: number;
  height?: number;
}

export function ProgressBar({ ratio, height = 4 }: ProgressBarProps) {
  const theme = useAppTheme();
  const clamped = Math.min(1, Math.max(0, ratio));

  return (
    <View
      style={[
        styles.track,
        {
          height,
          backgroundColor: theme.colors.fill,
          borderRadius: height / 2,
        },
      ]}
    >
      <View
        style={{
          width: `${clamped * 100}%`,
          height: '100%',
          backgroundColor: theme.colors.accent,
          borderRadius: height / 2,
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    width: '100%',
    overflow: 'hidden',
  },
});
