import { create } from 'zustand';

import {
  DICT_RULE_LIMIT,
  createEmptyDictRule,
  loadDictRules,
  saveDictRules,
  type DictRule,
  type DictRuleDraft,
} from '@/services/dictRules';

/**
 * 词典规则。
 *
 * 阅读页用这里的启用规则生成「词典」菜单，管理页负责增删改。
 * 规则为空时不显示划词入口。
 */

export interface DictRulesState {
  rules: DictRule[];
  loaded: boolean;
  load: () => Promise<void>;
  /** 新增规则；已达上限时返回 null，不写入 store */
  addRule: (draft: DictRuleDraft) => DictRule | null;
  updateRule: (id: string, draft: DictRuleDraft) => void;
  removeRule: (id: string) => void;
  setRuleEnabled: (id: string, enabled: boolean) => void;
  moveRule: (id: string, direction: -1 | 1) => void;
  /** 批量导入，返回真正新增的条数；相同查询地址视为重复 */
  importRules: (drafts: readonly DictRuleDraft[]) => number;
}

function persistRules(rules: readonly DictRule[]): void {
  void saveDictRules(rules).catch(() => undefined);
}

function normalizeDraft(draft: DictRuleDraft): DictRuleDraft {
  return {
    name: draft.name.trim().slice(0, 60),
    urlRule: draft.urlRule.trim().slice(0, 2000),
    enabled: draft.enabled,
  };
}

function toRule(draft: DictRuleDraft, order: number): DictRule {
  const normalized = normalizeDraft(draft);

  return {
    ...createEmptyDictRule(),
    name: normalized.name,
    urlRule: normalized.urlRule,
    enabled: normalized.enabled ?? true,
    order,
  };
}

export const useDictRulesStore = create<DictRulesState>((set, get) => ({
  rules: [],
  loaded: false,

  load: async () => {
    if (get().loaded) {
      return;
    }

    const rules = await loadDictRules();
    set({ rules, loaded: true });
  },

  addRule: (draft) => {
    if (get().rules.length >= DICT_RULE_LIMIT) {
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
            urlRule: normalized.urlRule,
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
    const existing = new Set(get().rules.map((rule) => rule.urlRule));
    const additions: DictRule[] = [];

    drafts.forEach((draft) => {
      if (get().rules.length + additions.length >= DICT_RULE_LIMIT) {
        return;
      }

      const normalized = normalizeDraft(draft);

      if (normalized.urlRule.length === 0 || existing.has(normalized.urlRule)) {
        return;
      }

      existing.add(normalized.urlRule);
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
