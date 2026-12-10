import { Pressable, StyleSheet, View } from 'react-native';

import { useAppTheme } from '@/theme';
import { AppText } from './AppText';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  options: readonly SegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
}

/**
 * iOS 分段控件。
 */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
}: SegmentedControlProps<T>) {
  const theme = useAppTheme();

  return (
    <View
      style={[
        styles.track,
        {
          backgroundColor: theme.colors.fill,
          borderRadius: theme.radius.sm,
          padding: 2,
        },
      ]}
    >
      {options.map((option) => {
        const active = option.value === value;

        return (
          <Pressable
            key={option.value}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(option.value)}
            style={[
              styles.segment,
              {
                borderRadius: theme.radius.xs,
                backgroundColor: active ? theme.colors.surface : 'transparent',
              },
              active && theme.scheme === 'light' ? styles.segmentShadow : null,
            ]}
          >
            <AppText
              variant="footnote"
              color={active ? 'label' : 'secondaryLabel'}
              numberOfLines={1}
              style={active ? styles.activeLabel : undefined}
            >
              {option.label}
            </AppText>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: {
    flexDirection: 'row',
  },
  segment: {
    flex: 1,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentShadow: {
    shadowColor: '#000000',
    shadowOpacity: 0.08,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 2 },
  },
  activeLabel: {
    fontWeight: '600',
  },
});
