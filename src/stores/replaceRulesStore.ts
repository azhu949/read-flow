import { create } from 'zustand';

import {
  REPLACE_RULE_LIMIT,
  createEmptyReplaceRule,
  loadDisabledRulesMap,
  loadReplaceRules,
  saveDisabledRulesMap,
  saveReplaceRules,
  type ReplaceRule,
  type ReplaceRuleDraft,
} from '@/services/replaceRules';

/**
 * 替换净化规则。
 *
 * 规则与「本书停用」列表都放在内存里，读写统一走这里，
 * 阅读页与管理页订阅同一份数据，改完立刻重排，不需要重抓正文。
 */

export interface ReplaceRulesState {
  rules: ReplaceRule[];
  /** 按书停用的规则 id */
  disabledByBook: Record<string, string[]>;
  /** 是否已从数据库读取过 */
  loaded: boolean;
  load: () => Promise<void>;
  addRule: (draft: ReplaceRuleDraft) => ReplaceRule;
  updateRule: (id: string, draft: ReplaceRuleDraft) => void;
  removeRule: (id: string) => void;
  setRuleEnabled: (id: string, enabled: boolean) => void;
  moveRule: (id: string, direction: -1 | 1) => void;
  /** 按书记住单条规则的停用状态 */
  setRuleDisabledForBook: (bookId: string, ruleId: string, disabled: boolean) => void;
  /** 批量导入，返回真正新增的条数；相同查找内容与匹配方式视为重复 */
  importRules: (drafts: readonly ReplaceRuleDraft[]) => number;
}

function persistRules(rules: readonly ReplaceRule[]): void {
  void saveReplaceRules(rules).catch(() => undefined);
}

function normalizeDraft(draft: ReplaceRuleDraft): ReplaceRuleDraft {
  return {
    name: draft.name.trim().slice(0, 120),
    pattern: draft.pattern.trim(),
    replacement: draft.replacement,
    isRegex: draft.isRegex,
  };
}

function toRule(draft: ReplaceRuleDraft, order: number): ReplaceRule {
  const normalized = normalizeDraft(draft);

  return {
    ...createEmptyReplaceRule(),
    name: normalized.name,
    pattern: normalized.pattern,
    replacement: normalized.replacement,
    isRegex: normalized.isRegex,
    order,
  };
}

export const useReplaceRulesStore = create<ReplaceRulesState>((set, get) => ({
  rules: [],
  disabledByBook: {},
  loaded: false,

  load: async () => {
    if (get().loaded) {
      return;
    }

    const [rules, disabledByBook] = await Promise.all([loadReplaceRules(), loadDisabledRulesMap()]);
    set({ rules, disabledByBook, loaded: true });
  },

  addRule: (draft) => {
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
            pattern: normalized.pattern,
            replacement: normalized.replacement,
            isRegex: normalized.isRegex,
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

  setRuleDisabledForBook: (bookId, ruleId, disabled) => {
    const current = get().disabledByBook;
    const list = current[bookId] ?? [];
    const nextList = disabled
      ? Array.from(new Set([...list, ruleId]))
      : list.filter((id) => id !== ruleId);

    const next = { ...current };

    if (nextList.length > 0) {
      next[bookId] = nextList;
    } else {
      delete next[bookId];
    }

    set({ disabledByBook: next });
    void saveDisabledRulesMap(next).catch(() => undefined);
  },

  importRules: (drafts) => {
    const existing = new Set(
      get().rules.map((rule) => `${rule.isRegex ? '1' : '0'}|${rule.pattern}`),
    );
    const additions: ReplaceRule[] = [];

    drafts.forEach((draft) => {
      if (get().rules.length + additions.length >= REPLACE_RULE_LIMIT) {
        return;
      }

      const normalized = normalizeDraft(draft);

      if (normalized.pattern.length === 0) {
        return;
      }

      const key = `${normalized.isRegex ? '1' : '0'}|${normalized.pattern}`;

      if (existing.has(key)) {
        return;
      }

      existing.add(key);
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
