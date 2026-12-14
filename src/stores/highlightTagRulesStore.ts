import { create } from 'zustand';

import {
  HIGHLIGHT_TAG_RULE_LIMIT,
  createEmptyHighlightTagRule,
  loadHighlightTagRules,
  saveHighlightTagRules,
  type HighlightTagRule,
  type HighlightTagRuleDraft,
} from '@/services/highlightTagRules';

/**
 * 高亮标签规则。
 *
 * 阅读页与管理页共享同一份数据，改完立即对当前正文重新着色，
 * 不需要重新抓取章节。规则只对带标签区间的缓存正文生效，
 * 旧缓存章节重新缓存后才会出现对应区间。
 */

export interface HighlightTagRulesState {
  rules: HighlightTagRule[];
  /** 是否已从数据库读取过 */
  loaded: boolean;
  load: () => Promise<void>;
  /** 新增规则；已达上限时返回 null，不写入 store */
  addRule: (draft: HighlightTagRuleDraft) => HighlightTagRule | null;
  updateRule: (id: string, draft: HighlightTagRuleDraft) => void;
  removeRule: (id: string) => void;
  setRuleEnabled: (id: string, enabled: boolean) => void;
  moveRule: (id: string, direction: -1 | 1) => void;
  /** 批量导入，返回真正新增的条数；相同标签视为重复 */
  importRules: (drafts: readonly HighlightTagRuleDraft[]) => number;
}

function persistRules(rules: readonly HighlightTagRule[]): void {
  void saveHighlightTagRules(rules).catch(() => undefined);
}

function normalizeDraft(draft: HighlightTagRuleDraft): HighlightTagRuleDraft {
  return {
    name: draft.name.trim().slice(0, 60),
    tag: draft.tag.trim().slice(0, 80),
    color: draft.color.trim(),
    enabled: draft.enabled,
  };
}

function toRule(draft: HighlightTagRuleDraft, order: number): HighlightTagRule {
  const normalized = normalizeDraft(draft);

  return {
    ...createEmptyHighlightTagRule(),
    name: normalized.name,
    tag: normalized.tag,
    color: normalized.color,
    enabled: normalized.enabled ?? true,
    order,
  };
}

export const useHighlightTagRulesStore = create<HighlightTagRulesState>((set, get) => ({
  rules: [],
  loaded: false,

  load: async () => {
    if (get().loaded) {
      return;
    }

    const rules = await loadHighlightTagRules();
    set({ rules, loaded: true });
  },

  addRule: (draft) => {
    if (get().rules.length >= HIGHLIGHT_TAG_RULE_LIMIT) {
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
            tag: normalized.tag,
            color: normalized.color,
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
    const existing = new Set(get().rules.map((rule) => rule.tag));
    const additions: HighlightTagRule[] = [];

    drafts.forEach((draft) => {
      if (get().rules.length + additions.length >= HIGHLIGHT_TAG_RULE_LIMIT) {
        return;
      }

      const normalized = normalizeDraft(draft);

      if (normalized.tag.length === 0 || existing.has(normalized.tag)) {
        return;
      }

      existing.add(normalized.tag);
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
