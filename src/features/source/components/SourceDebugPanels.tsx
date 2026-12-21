import { ChevronDown, ChevronUp } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import type {
  SourceDebugExchange,
  SourceDebugStage,
  SourceDebugStep,
} from '@/services/sourceDebug';
import { useAppTheme } from '@/theme';

export const DEBUG_STAGE_LABELS: Record<SourceDebugStage, string> = {
  search: '搜索',
  detail: '详情',
  toc: '目录',
  content: '正文',
};

const CODE_FONT = Platform.select({ ios: 'Menlo', default: 'monospace' }) ?? 'monospace';

function formatHeaders(headers: Record<string, string>): string {
  const entries = Object.entries(headers);

  if (entries.length === 0) {
    return '（无）';
  }

  return entries.map(([name, value]) => `${name}: ${value}`).join('\n');
}

function CodeBlock({ text, label }: { text: string; label: string }) {
  const theme = useAppTheme();

  return (
    <View style={{ marginTop: theme.spacing.sm }}>
      <AppText variant="caption1" color="tertiaryLabel">
        {label}
      </AppText>

      <AppText
        selectable
        style={[styles.code, { color: theme.colors.secondaryLabel, marginTop: 2 }]}
      >
        {text || '（空）'}
      </AppText>
    </View>
  );
}

/**
 * 单次 HTTP 请求/响应的展开卡片。
 *
 * 折叠时只显示阶段、方法、状态、耗时与地址；展开后可查看脱敏后的请求头、
 * 请求体与响应体（超过长度上限时标注已截断）。
 */
export function SourceDebugExchangeCard({
  exchange,
  initiallyExpanded = false,
}: {
  exchange: SourceDebugExchange;
  initiallyExpanded?: boolean;
}) {
  const theme = useAppTheme();
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const stageLabel = DEBUG_STAGE_LABELS[exchange.stage];
  const response = exchange.response;

  return (
    <Card style={{ marginTop: theme.spacing.md }}>
      <Pressable
        onPress={() => setExpanded((current) => !current)}
        accessibilityRole="button"
        accessibilityLabel={`${stageLabel}请求详情`}
        style={styles.exchangeHeader}
      >
        <View style={{ flex: 1 }}>
          <AppText variant="subheadline">
            {stageLabel} · {exchange.request.method}
          </AppText>

          <AppText variant="caption1" color="tertiaryLabel" style={{ marginTop: 2 }}>
            {exchange.elapsedMs} ms · {expanded ? '收起请求与响应' : '查看请求与响应'}
          </AppText>
        </View>

        <View style={styles.exchangeStatus}>
          {response ? (
            <AppText variant="caption1" color={response.status >= 400 ? 'warning' : 'success'}>
              HTTP {response.status}
            </AppText>
          ) : (
            <AppText variant="caption1" color="danger">
              请求失败
            </AppText>
          )}

          {expanded ? (
            <ChevronUp size={16} strokeWidth={2} color={theme.colors.tertiaryLabel} />
          ) : (
            <ChevronDown size={16} strokeWidth={2} color={theme.colors.tertiaryLabel} />
          )}
        </View>
      </Pressable>

      <AppText
        variant="caption1"
        color="secondaryLabel"
        selectable
        numberOfLines={2}
        style={{ marginTop: theme.spacing.xs }}
      >
        {exchange.request.url}
      </AppText>

      {expanded ? (
        <View style={{ marginTop: theme.spacing.sm }}>
          <CodeBlock label="请求头" text={formatHeaders(exchange.request.headers)} />

          {exchange.request.body !== null ? (
            <CodeBlock label="请求体" text={exchange.request.body} />
          ) : null}

          {exchange.error ? (
            <AppText variant="caption1" color="danger" style={{ marginTop: theme.spacing.sm }}>
              {exchange.error}
            </AppText>
          ) : null}

          {response ? (
            <>
              <View
                style={[
                  styles.responseMeta,
                  { marginTop: theme.spacing.sm, borderTopColor: theme.colors.separator },
                ]}
              >
                <AppText variant="caption1" color="tertiaryLabel">
                  响应体 · {response.bodyLength} 字符
                  {response.truncated ? ' · 已截断' : ''}
                </AppText>
              </View>

              <CodeBlock label="响应内容" text={response.body} />

              {response.setCookie.length > 0 ? (
                <CodeBlock label="Set-Cookie" text={response.setCookie.join('\n')} />
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}
    </Card>
  );
}

const STEP_STATUS_LABELS: Record<SourceDebugStep['status'], string> = {
  success: '成功',
  empty: '无输出',
  error: '失败',
};

function stepStatusColor(status: SourceDebugStep['status']): 'success' | 'warning' | 'danger' {
  if (status === 'error') {
    return 'danger';
  }

  if (status === 'empty') {
    return 'warning';
  }

  return 'success';
}

function describeStepOutput(step: SourceDebugStep): string {
  if (step.status === 'error') {
    const message = step.error ?? '规则执行失败';

    return step.note ? `${message}（${step.note}）` : message;
  }

  if (step.itemCount !== null) {
    const count = step.itemCount > 0 ? `命中 ${step.itemCount} 个条目` : '没有命中条目';

    return step.note ? `${count}（${step.note}）` : count;
  }

  if (step.output) {
    return `输出：${step.output}`;
  }

  return '没有提取到内容';
}

/**
 * 规则逐步结果列表。
 *
 * 按执行顺序展示每个字段对应的规则与输出：列表规则显示命中条目数，
 * 字段规则显示提取结果前缀，失败时显示错误原因。
 */
export function SourceDebugStepList({ steps }: { steps: readonly SourceDebugStep[] }) {
  const theme = useAppTheme();

  if (steps.length === 0) {
    return null;
  }

  return (
    <Card padded={false} style={{ marginTop: theme.spacing.md }}>
      {steps.map((step, index) => {
        const fieldLabel = step.field || DEBUG_STAGE_LABELS[step.stage];
        const itemLabel = step.itemIndex !== null ? ` #${step.itemIndex + 1}` : '';

        return (
          <View
            key={`${step.field}-${step.itemIndex ?? 'rule'}-${index}`}
            style={{
              paddingVertical: theme.spacing.md,
              paddingHorizontal: theme.layout.cardPadding,
              borderBottomWidth: index === steps.length - 1 ? 0 : theme.layout.hairline,
              borderBottomColor: theme.colors.separator,
            }}
          >
            <View style={styles.stepHeader}>
              <AppText variant="footnote" style={{ flex: 1 }}>
                {fieldLabel}
                {itemLabel}
              </AppText>

              <AppText variant="caption1" color={stepStatusColor(step.status)}>
                {STEP_STATUS_LABELS[step.status]} · {step.elapsedMs} ms
              </AppText>
            </View>

            <AppText
              selectable
              style={[styles.code, { color: theme.colors.tertiaryLabel, marginTop: 4 }]}
            >
              {step.rule}
            </AppText>

            <AppText
              variant="caption1"
              color={step.status === 'error' ? 'danger' : 'secondaryLabel'}
              selectable
              style={{ marginTop: 4 }}
            >
              {describeStepOutput(step)}
            </AppText>
          </View>
        );
      })}
    </Card>
  );
}

const styles = StyleSheet.create({
  code: {
    fontFamily: CODE_FONT,
    fontSize: 11,
    lineHeight: 16,
  },
  exchangeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  exchangeStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  responseMeta: {
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  stepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
});
