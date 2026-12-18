import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import {
  buildDictRulesJson,
  buildHighlightTagRulesJson,
  buildReplaceRulesJson,
  buildTxtTocRulesJson,
} from '@/features/backup/legado';
import type { TxtTocRule } from '@/features/local-books/txt/tocRules';
import type { DictRule } from '@/services/dictRules';
import type { HighlightTagRule } from '@/services/highlightTagRules';
import type { ReplaceRule } from '@/services/replaceRules';

/**
 * 规则独立导出。
 *
 * 各规则管理页把当前规则导出为 Legado 兼容的 JSON 文件，通过系统分享保存或发送；
 * 导出内容与备份 zip 里对应规则文件使用同一套字段，可以再次导入本应用或 Legado。
 * 文件写入缓存目录，与书源导出使用同一套方式。
 */

export type RuleExportResult = 'shared' | 'unavailable';

async function shareRuleJson(
  filePrefix: string,
  json: string,
  dialogTitle: string,
): Promise<RuleExportResult> {
  const available = await Sharing.isAvailableAsync();

  if (!available) {
    return 'unavailable';
  }

  const file = new File(Paths.cache, `${filePrefix}-${Date.now()}.json`);

  file.create({ overwrite: true });
  await file.write(json);

  await Sharing.shareAsync(file.uri, {
    mimeType: 'application/json',
    dialogTitle,
  });

  return 'shared';
}

/** 导出替换净化规则（Legado 的 replaceRule.json 字段） */
export function exportReplaceRules(rules: readonly ReplaceRule[]): Promise<RuleExportResult> {
  return shareRuleJson('readflow-replace-rules', buildReplaceRulesJson(rules), '导出替换净化规则');
}

/** 导出 TXT 目录规则（Legado 的 txtTocRule.json 字段） */
export function exportTxtTocRules(rules: readonly TxtTocRule[]): Promise<RuleExportResult> {
  return shareRuleJson('readflow-txt-toc-rules', buildTxtTocRulesJson(rules), '导出 TXT 目录规则');
}

/** 导出词典规则（Legado 的 dictRule.json 字段） */
export function exportDictRules(rules: readonly DictRule[]): Promise<RuleExportResult> {
  return shareRuleJson('readflow-dict-rules', buildDictRulesJson(rules), '导出词典规则');
}

/**
 * 导出高亮标签规则。
 *
 * 字段为本应用扩展格式（name / tag / color / enabled / order），
 * 与备份里的 readflowHighlightTagRule.json 一致，不占用 Legado 的 highlightTagRule.json。
 */
export function exportHighlightTagRules(
  rules: readonly HighlightTagRule[],
): Promise<RuleExportResult> {
  return shareRuleJson(
    'readflow-highlight-tag-rules',
    buildHighlightTagRulesJson(rules),
    '导出高亮标签规则',
  );
}
