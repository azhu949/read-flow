import { Host, ProgressView } from '@expo/ui/swift-ui';
import { controlSize, progressViewStyle, tint } from '@expo/ui/swift-ui/modifiers';

import { useAppTheme } from '@/theme';

interface SpinnerProps {
  size?: 'small' | 'regular';
  color?: string;
}

/**
 * iOS 原生加载指示器：SwiftUI ProgressView 的环形样式。
 */
export function Spinner({ size = 'regular', color }: SpinnerProps) {
  const theme = useAppTheme();

  return (
    <Host matchContents colorScheme={theme.scheme} seedColor={theme.colors.accent}>
      <ProgressView
        modifiers={[
          progressViewStyle('circular'),
          ...(size === 'small' ? [controlSize('small')] : []),
          tint(color ?? theme.colors.accent),
        ]}
      />
    </Host>
  );
}
