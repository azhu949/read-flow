import { create } from 'zustand';

import type { TxtTocRule } from '@/features/local-books/txt/tocRules';
import {
  MAX_TXT_TOC_RULE_LENGTH,
  TXT_TOC_RULE_LIMIT,
  createEmptyTxtTocRule,
  loadTxtTocRules,
  saveTxtTocRules,
  type TxtTocRuleDraft,
} from '@/services/txtTocRules';

/**
 * TXT 目录规则。
 *
 * 阅读器、书籍详情与管理页共享这一份数据：导入 TXT 与重新分章
 * 都从这里取启用规则，改完立即对下一次解析生效。
 */

export interface TxtTocRulesState {
  rules: TxtTocRule[];
  /** 是否已从数据库读取过 */
  loaded: boolean;
  load: () => Promise<void>;
  /** 新增规则；已达上限时返回 null，不写入 store */
  addRule: (draft: TxtTocRuleDraft) => TxtTocRule | null;
  updateRule: (id: string, draft: TxtTocRuleDraft) => void;
  removeRule: (id: string) => void;
  setRuleEnabled: (id: string, enabled: boolean) => void;
  moveRule: (id: string, direction: -1 | 1) => void;
  /** 批量导入，返回真正新增的条数；相同正则视为重复 */
  importRules: (drafts: readonly TxtTocRuleDraft[]) => number;
}

function persistRules(rules: readonly TxtTocRule[]): void {
  void saveTxtTocRules(rules).catch(() => undefined);
}

function normalizeDraft(draft: TxtTocRuleDraft): TxtTocRuleDraft {
  return {
    name: draft.name.trim().slice(0, 120),
    // 与持久层同一上限，避免超长正则保存后重启被截断成非法写法而静默丢失
    volumeRule: draft.volumeRule?.trim().slice(0, MAX_TXT_TOC_RULE_LENGTH),
    rule: draft.rule.trim().slice(0, MAX_TXT_TOC_RULE_LENGTH),
    example: draft.example.trim().slice(0, 200),
    // 编辑时草稿通常不带 enabled，保持原值而不是悄悄启用
    enabled: draft.enabled,
  };
}

function toRule(draft: TxtTocRuleDraft, order: number): TxtTocRule {
  const normalized = normalizeDraft(draft);

  return {
    ...createEmptyTxtTocRule(),
    name: normalized.name,
    rule: normalized.rule,
    volumeRule: normalized.volumeRule,
    example: normalized.example,
    enabled: normalized.enabled ?? true,
    order,
  };
}

export const useTxtTocRulesStore = create<TxtTocRulesState>((set, get) => ({
  rules: [],
  loaded: false,

  load: async () => {
    if (get().loaded) {
      return;
    }

    const rules = await loadTxtTocRules();
    set({ rules, loaded: true });
  },

  addRule: (draft) => {
    // 管理页打开新建面板时已拦截上限，这里再兜底一次
    if (get().rules.length >= TXT_TOC_RULE_LIMIT) {
      return null;
    }

    const next = toRule(draft, get().rules.length);
    const rules = [...get().rules, next];
    set({ rules });
    persistRules(rules);
    return next;
  },

  updateRule: (id, draft) => {
    const normalized = normalizeDraft(draft);
    const rules = get().rules.map((rule) =>
      rule.id === id
        ? {
            ...rule,
            name: normalized.name,
            rule: normalized.rule,
            volumeRule: normalized.volumeRule,
            example: normalized.example,
            enabled: normalized.enabled ?? rule.enabled,
          }
        : rule,
    );

    set({ rules });
    persistRules(rules);
  },

  removeRule: (id) => {
    const rules = get()
      .rules.filter((rule) => rule.id !== id)
      .map((rule, index) => ({ ...rule, order: index }));

    set({ rules });
    persistRules(rules);
  },

  setRuleEnabled: (id, enabled) => {
    const rules = get().rules.map((rule) => (rule.id === id ? { ...rule, enabled } : rule));
    set({ rules });
    persistRules(rules);
  },

  moveRule: (id, direction) => {
    const rules = [...get().rules];
    const index = rules.findIndex((rule) => rule.id === id);
    const target = index + direction;

    if (index < 0 || target < 0 || target >= rules.length) {
      return;
    }

    const [moved] = rules.splice(index, 1);
    rules.splice(target, 0, moved);

    const reordered = rules.map((rule, position) => ({ ...rule, order: position }));
    set({ rules: reordered });
    persistRules(reordered);
  },

  importRules: (drafts) => {
    const existing = new Set(get().rules.map((rule) => rule.rule));
    const additions: TxtTocRule[] = [];

    drafts.forEach((draft) => {
      if (get().rules.length + additions.length >= TXT_TOC_RULE_LIMIT) {
        return;
      }

      const normalized = normalizeDraft(draft);

      if (normalized.rule.length === 0 || existing.has(normalized.rule)) {
        return;
      }

      existing.add(normalized.rule);
      additions.push(toRule(normalized, get().rules.length + additions.length));
    });

    if (additions.length === 0) {
      return 0;
    }

    const rules = [...get().rules, ...additions];
    set({ rules });
    persistRules(rules);

    return additions.length;
  },
}));
