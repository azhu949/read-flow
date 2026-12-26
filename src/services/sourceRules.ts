import { createRepositories, getDatabase } from '@/database';
import type { BookSource } from '@/domain';
import { parseSourceHeaders, sourceHeaderProxy } from '@/engine/source/legadoConfig';
import { migrateLegadoSourceConfig } from '@/engine/source/legadoLegacy';
import { enqueueBookSourceWrite } from '@/services/bookSourceWriteQueue';
import { AppError } from '@/utils/errors';

/**
 * 书源规则编辑器数据层。
 *
 * 只暴露当前引擎真正会读取的常用字段（搜索 / 详情 / 目录 / 正文 / 发现、变量说明），
 * 源变量值存在书源会话里，段评、词典、发现按钮等其余字段原样保留在 raw_config 里，
 * 保存时做「合并」而不是整体覆盖，避免编辑器把不认识的规则写丢。
 */

export type SourceRuleGroupKey =
  'ruleSearch' | 'ruleExplore' | 'ruleBookInfo' | 'ruleToc' | 'ruleContent';

export interface SourceRuleFieldDef {
  key: string;
  label: string;
  hint?: string;
}

export interface SourceRuleGroupDef {
  key: SourceRuleGroupKey;
  title: string;
  description: string;
  fields: readonly SourceRuleFieldDef[];
}

export const SOURCE_RULE_GROUPS: readonly SourceRuleGroupDef[] = [
  {
    key: 'ruleSearch',
    title: '搜索',
    description: '搜索结果列表与字段，配合 searchUrl 使用',
    fields: [
      {
        key: 'bookList',
        label: '书籍列表 bookList',
        hint: 'CSS / JSONPath / 正则，也可用 @js: 脚本',
      },
      { key: 'name', label: '书名 name' },
      { key: 'author', label: '作者 author' },
      { key: 'bookUrl', label: '详情地址 bookUrl' },
      { key: 'coverUrl', label: '封面 coverUrl' },
      { key: 'intro', label: '简介 intro' },
      { key: 'kind', label: '分类 kind' },
      { key: 'lastChapter', label: '最新章节 lastChapter' },
      { key: 'wordCount', label: '字数 wordCount' },
    ],
  },
  {
    key: 'ruleBookInfo',
    title: '详情',
    description: '书籍详情页的字段，init 用来先把响应转成 JSON',
    fields: [
      { key: 'init', label: '预处理 init', hint: '可选，脚本把响应转换成 JSON 后再解析' },
      { key: 'name', label: '书名 name' },
      { key: 'author', label: '作者 author' },
      { key: 'kind', label: '分类 kind' },
      { key: 'lastChapter', label: '最新章节 lastChapter' },
      { key: 'intro', label: '简介 intro' },
      { key: 'coverUrl', label: '封面 coverUrl' },
      { key: 'wordCount', label: '字数 wordCount' },
      { key: 'tocUrl', label: '目录地址 tocUrl' },
      {
        key: 'relatedBooks',
        label: '关联书籍 relatedBooks',
        hint: 'JSON 数组，每项填写 title 和 url。地址脚本可读取当前 book',
      },
    ],
  },
  {
    key: 'ruleToc',
    title: '目录',
    description: '章节列表与章节字段，分卷可用 is_volume 标记',
    fields: [
      { key: 'chapterList', label: '章节列表 chapterList' },
      { key: 'chapterName', label: '章节名 chapterName' },
      { key: 'chapterUrl', label: '章节地址 chapterUrl' },
      { key: 'updateTime', label: '更新时间 updateTime', hint: '可写成「卷名 | 时间」用于分卷' },
    ],
  },
  {
    key: 'ruleContent',
    title: '正文',
    description: '章节正文的提取与净化规则',
    fields: [
      { key: 'content', label: '正文内容 content' },
      {
        key: 'themeAware',
        label: '跟随阅读配色 themeAware',
        hint: '填 true 或 1 启用，切换配色后重新获取正文和图片。留空或填 false 关闭。',
      },
      {
        key: 'replaceRegex',
        label: '合并后替换 replaceRegex',
        hint: '##正则##替换 替换全部，末尾加 ### 只保留首个匹配的替换结果',
      },
    ],
  },
  {
    key: 'ruleExplore',
    title: '发现',
    description: '发现页分类的书籍列表，配合 exploreUrl 使用',
    fields: [
      { key: 'bookList', label: '书籍列表 bookList' },
      { key: 'name', label: '书名 name' },
      { key: 'author', label: '作者 author' },
      { key: 'bookUrl', label: '详情地址 bookUrl' },
      { key: 'coverUrl', label: '封面 coverUrl' },
      { key: 'intro', label: '简介 intro' },
      { key: 'kind', label: '分类 kind' },
      { key: 'lastChapter', label: '最新章节 lastChapter' },
    ],
  },
];

export interface SourceRuleValues {
  searchUrl: string;
  exploreUrl: string;
  homepageModules: string;
  charset: string;
  /** 请求头 JSON 文本，编辑时按原文展示 */
  headerText: string;
  loginUrl: string;
  /** 源变量说明，对应 Legado 的 variableComment，显示在书源变量弹层 */
  variableComment: string;
  rules: Record<SourceRuleGroupKey, Record<string, string>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readText(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function readRuleGroup(value: unknown): Record<string, string> {
  if (!isRecord(value)) {
    return {};
  }

  const rules: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    if (key === 'themeAware' && (typeof item === 'boolean' || typeof item === 'number')) {
      rules[key] = String(item);
    } else if (typeof item === 'string') {
      rules[key] = item;
    }
  });

  return rules;
}

function parseRawConfig(rawConfig: string): Record<string, unknown> {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    throw new AppError('VALIDATION_FAILED', '书源原始配置不是合法 JSON，无法编辑规则');
  }

  if (!isRecord(parsed)) {
    throw new AppError('VALIDATION_FAILED', '书源原始配置格式不正确，无法编辑规则');
  }

  // 旧书源（旧字段名 / 旧 URL 语法）在读取与保存时按同一迁移规则规范化
  return migrateLegadoSourceConfig(parsed);
}

/**
 * 把 raw_config 里的 header 读成编辑框文本。
 *
 * Legado 书源的 header 通常是 JSON 字符串（引擎 parseSourceHeaders 按字符串解析），
 * 少数导出是对象，两种都要能编辑；无法解析成对象的原文也原样展示，
 * 避免编辑框看着是空、保存时把请求头静默删掉。
 */
function readHeaderText(value: unknown): string {
  const parsed = parseSourceHeaders(value);
  const proxy = sourceHeaderProxy(parsed);
  if (proxy) parsed.proxy = proxy;

  if (Object.keys(parsed).length > 0) {
    return JSON.stringify(parsed, null, 2);
  }

  return typeof value === 'string' ? value.trim() : '';
}

export function readSourceRuleValues(rawConfig: string): SourceRuleValues {
  const config = parseRawConfig(rawConfig);
  const rules = {} as Record<SourceRuleGroupKey, Record<string, string>>;

  SOURCE_RULE_GROUPS.forEach((group) => {
    rules[group.key] = readRuleGroup(config[group.key]);
  });

  return {
    searchUrl: readText(config.searchUrl),
    exploreUrl: readText(config.exploreUrl),
    homepageModules: readText(config.homepageModules),
    charset: readText(config.charset),
    headerText: readHeaderText(config.header),
    loginUrl: readText(config.loginUrl),
    variableComment: readText(config.variableComment),
    rules,
  };
}

/** 读取书源变量说明，原始配置损坏时返回空串，避免详情页被展示逻辑拖垮 */
export function readSourceVariableComment(rawConfig: string): string {
  try {
    const config = parseRawConfig(rawConfig);

    return readText(config.variableComment).trim();
  } catch {
    return '';
  }
}

/** 统计已填写的规则字段数，用于页面概览 */
export function countFilledRuleFields(values: SourceRuleValues): number {
  let total = 0;

  SOURCE_RULE_GROUPS.forEach((group) => {
    const rules = values.rules[group.key];

    group.fields.forEach((field) => {
      if ((rules[field.key] ?? '').trim().length > 0) {
        total += 1;
      }
    });
  });

  return total;
}

/** 解析并校验请求头 JSON：空文本表示删除 header */
export function parseHeaderText(text: string): Record<string, string> | null {
  const trimmed = text.trim();

  if (!trimmed) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new AppError('VALIDATION_FAILED', '请求头必须是合法 JSON，例如 {"User-Agent":"..."}');
  }

  if (!isRecord(parsed)) {
    throw new AppError('VALIDATION_FAILED', '请求头必须是 JSON 对象');
  }

  const header: Record<string, string> = {};

  Object.entries(parsed).forEach(([key, value]) => {
    if (typeof value === 'string') {
      header[key] = value;
      return;
    }

    if (typeof value === 'number' || typeof value === 'boolean') {
      header[key] = String(value);
    }
  });

  return header;
}

export async function saveSourceRuleValues(
  id: string,
  values: SourceRuleValues,
): Promise<BookSource> {
  return enqueueBookSourceWrite(async () => {
    try {
      const db = await getDatabase();
      const repositories = createRepositories(db);
      const source = await repositories.sources.getById(id);

      if (!source) {
        throw new AppError('NOT_FOUND', '书源不存在或已被删除');
      }

      const config = parseRawConfig(source.rawConfig);
      const originalHeaderText = readHeaderText(config.header);
      const headerText = values.headerText.trim();

      config.searchUrl = values.searchUrl.trim();
      config.exploreUrl = values.exploreUrl.trim();
      if (values.homepageModules.trim() !== readText(config.homepageModules).trim()) {
        if (values.homepageModules.trim()) config.homepageModules = values.homepageModules.trim();
        else delete config.homepageModules;
      }

      const charset = values.charset.trim();

      if (charset) {
        config.charset = charset;
      } else {
        delete config.charset;
      }

      const loginUrl = values.loginUrl.trim();

      if (loginUrl) {
        config.loginUrl = loginUrl;
      } else {
        delete config.loginUrl;
      }

      const variableComment = values.variableComment.trim();

      if (variableComment) {
        config.variableComment = variableComment;
      } else {
        delete config.variableComment;
      }

      // 请求头只在用户真正改动时写回：未改动完全保留原值（字符串仍是字符串），
      // 避免「改一条规则顺手把字符串形态的 header 删掉」
      if (headerText !== originalHeaderText) {
        const header = parseHeaderText(headerText);

        if (header) {
          config.header = typeof config.header === 'string' ? JSON.stringify(header) : header;
        } else {
          delete config.header;
        }

        // 回读自检：写了请求头却读不回来时中止保存，不再静默丢配置
        if (headerText && !readHeaderText(config.header)) {
          throw new AppError('VALIDATION_FAILED', '请求头校验失败：内容未能写入，已中止保存');
        }
      }

      SOURCE_RULE_GROUPS.forEach((group) => {
        const original = config[group.key];
        const edited = values.rules[group.key];
        const originalText = readRuleGroup(original);
        const base: Record<string, unknown> = isRecord(original) ? { ...original } : {};
        let changed = false;

        group.fields.forEach((field) => {
          const value = (edited[field.key] ?? '').trim();
          const previous = (originalText[field.key] ?? '').trim();

          // 未改动字段保持原值，保留数字、布尔、null 与嵌套值等非字符串键
          if (value === previous) {
            return;
          }

          changed = true;

          if (value) {
            base[field.key] = field.key === 'themeAware' ? /^(true|1)$/i.test(value) : value;
          } else {
            delete base[field.key];
          }
        });

        // 未编辑的规则组原样保留，避免非对象原值或特殊字段被静默删除
        if (!changed) {
          return;
        }

        if (Object.keys(base).length > 0) {
          config[group.key] = base;
        } else {
          delete config[group.key];
        }
      });

      const next: BookSource = {
        ...source,
        rawConfig: JSON.stringify(config),
        updatedAt: Date.now(),
      };

      await repositories.sources.save(next);

      return next;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }

      throw new AppError('DATABASE_QUERY_FAILED', '保存书源规则失败', error);
    }
  });
}
