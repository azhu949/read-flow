/**
 * 本章替换命中面板。
 *
 * 只展示本章实际命中的规则与片段，另列出本书已停用的规则以便恢复。
 * 面板不持有规则数据，替换与停用都交给阅读页和规则 store。
 */

import { X } from 'lucide-react-native';
import { Modal, Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import type { ReplaceRule, ReplaceRuleHit } from '@/services/replaceRules';
import type { ReaderPalette } from '@/theme/readerTheme';

interface ReplaceHitsPanelProps {
  visible: boolean;
  palette: ReaderPalette;
  bottomInset: number;
  hits: readonly ReplaceRuleHit[];
  totalHits: number;
  /** 本书已停用的规则，包含本章未命中的 */
  disabledRules: readonly ReplaceRule[];
  onToggleDisabled: (ruleId: string, disabled: boolean) => void;
  onManage: () => void;
  onClose: () => void;
}

function compact(value: string, limit: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();

  return flat.length > limit ? `${flat.slice(0, limit)}…` : flat;
}

export function ReplaceHitsPanel({
  visible,
  palette,
  bottomInset,
  hits,
  totalHits,
  disabledRules,
  onToggleDisabled,
  onManage,
  onClose,
}: ReplaceHitsPanelProps) {
  const labelStyle = { color: palette.mutedText, fontSize: 13 };

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: palette.scrim }]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />

        <View
          style={[
            styles.panel,
            {
              backgroundColor: palette.background,
              borderTopColor: palette.separator,
              paddingBottom: bottomInset + 20,
            },
          ]}
        >
          <View style={styles.header}>
            <AppText style={{ color: palette.text, fontSize: 16, fontWeight: '600' }}>
              替换净化
            </AppText>

            <Pressable
              onPress={onClose}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel="关闭替换净化面板"
            >
              <X size={20} color={palette.text} strokeWidth={2} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false}>
            <AppText style={[styles.summary, { color: palette.text, fontSize: 14 }]}>
              {totalHits > 0 ? `本章按规则替换 ${totalHits} 处。` : '本章没有命中任何规则。'}
            </AppText>

            {hits.length > 0 ? (
              <View style={{ marginTop: 12 }}>
                {hits.map((hit, index) => (
                  <View
                    key={hit.ruleId}
                    style={[
                      styles.hitRow,
                      {
                        borderTopWidth: index === 0 ? 0 : StyleSheet.hairlineWidth,
                        borderTopColor: palette.separator,
                        paddingVertical: 10,
                      },
                    ]}
                  >
                    <View style={styles.hitMain}>
                      <AppText style={{ color: palette.text, fontSize: 14 }} numberOfLines={1}>
                        {compact(hit.ruleName, 40)}
                      </AppText>

                      <AppText style={[labelStyle, { marginTop: 2 }]}>命中 {hit.count} 处</AppText>

                      {hit.samples.map((sample, sampleIndex) => (
                        <AppText
                          key={`${hit.ruleId}-${sampleIndex}`}
                          style={[labelStyle, { marginTop: 4 }]}
                          numberOfLines={2}
                        >
                          {compact(sample.before, 40)} →{' '}
                          {sample.after.length > 0 ? compact(sample.after, 30) : '删除'}
                        </AppText>
                      ))}
                    </View>

                    <Pressable
                      onPress={() => onToggleDisabled(hit.ruleId, true)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`本书停用规则 ${hit.ruleName}`}
                    >
                      <AppText style={{ color: palette.mutedText, fontSize: 13 }}>本书停用</AppText>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}

            {disabledRules.length > 0 ? (
              <>
                <AppText style={[styles.sectionLabel, labelStyle]}>
                  本书已停用 {disabledRules.length} 条
                </AppText>

                {disabledRules.map((rule) => (
                  <View key={rule.id} style={styles.disabledRow}>
                    <AppText
                      style={{ color: palette.mutedText, fontSize: 13, flex: 1 }}
                      numberOfLines={1}
                    >
                      {compact(rule.name || rule.pattern, 40)}
                      {rule.enabled ? '' : ' · 规则已关闭'}
                    </AppText>

                    <Pressable
                      onPress={() => onToggleDisabled(rule.id, false)}
                      hitSlop={8}
                      accessibilityRole="button"
                      accessibilityLabel={`本书恢复规则 ${rule.name || rule.pattern}`}
                    >
                      <AppText style={{ color: palette.text, fontSize: 13 }}>恢复</AppText>
                    </Pressable>
                  </View>
                ))}
              </>
            ) : null}

            <Pressable
              onPress={onManage}
              accessibilityRole="button"
              accessibilityLabel="管理替换规则"
              style={[
                styles.manageButton,
                { borderColor: palette.separator, borderWidth: StyleSheet.hairlineWidth },
              ]}
            >
              <AppText style={{ color: palette.text, fontSize: 15, fontWeight: '600' }}>
                管理替换规则
              </AppText>
            </Pressable>

            <AppText style={[styles.hint, labelStyle]}>
              替换只影响阅读显示，不改动缓存正文；在管理页可以新建、排序与在线导入规则。
            </AppText>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  panel: {
    maxHeight: '82%',
    paddingHorizontal: 20,
    paddingTop: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 4,
  },
  summary: {
    marginTop: 12,
    lineHeight: 20,
  },
  hitRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
  },
  hitMain: {
    flex: 1,
  },
  sectionLabel: {
    marginTop: 18,
    marginBottom: 6,
  },
  disabledRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 8,
  },
  manageButton: {
    marginTop: 18,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 12,
  },
  hint: {
    marginTop: 12,
    lineHeight: 18,
  },
});
