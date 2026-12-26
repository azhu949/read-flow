/**
 * 书源事件回调（ruleContent.callBackJs）与购买操作（ruleContent.payAction）。
 *
 * 对齐 Legado Team SourceCallBack / ReadBookActivity.payAction：
 * - eventListener 为 true 且配置了 callBackJs 时，按事件名派发回调脚本；
 * - 回调脚本绑定 event / result / book / chapter，java 由解释器宿主对象提供；
 * - 返回值是否为 true（String.isTrue）决定按钮点击类事件是否跳过原操作；
 * - payAction 绑定 book / chapter / title / baseUrl / result / src，返回绝对地址或 true。
 */

import type {
  LegadoBrowserHandler,
  LegadoBrowserPageOptions,
  LegadoJsAction,
} from '@/engine/legado-js/types';
import { readOptionCharset, splitUrlOptions } from '@/engine/legado-js/urlOptions';
import { createLegadoBookContext, createLegadoChapterContext } from '@/engine/source/legadoBook';
import {
  getLegadoCallBackJs,
  getLegadoPayAction,
  legadoBookTypeOf,
  validateLegadoBookType,
} from '@/engine/source/legadoConfig';
import { hasUrlTemplate, renderUrlTemplate } from '@/engine/source/urlTemplate';
import { extractLoginUiJs } from '@/engine/source/loginUiV2';
import { scriptValueToText } from '@/engine/rule/script';
import type { Book, Chapter } from '@/domain';
import { getErrorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';

import { chapterScriptExtras } from './chapterExtras';
import {
  createRuleRunner,
  loadSourceRuntime,
  runSourceScript,
  type SourceRuntime,
} from './sourceScript';

/** 对齐 SourceCallBack 的 20 个事件名 */
export const SOURCE_CALLBACK_EVENTS = {
  clickAuthor: 'clickAuthor',
  longClickAuthor: 'longClickAuthor',
  clickBookName: 'clickBookName',
  longClickBookName: 'longClickBookName',
  clickCustomButton: 'clickCustomButton',
  longClickCustomButton: 'longClickCustomButton',
  clickShareBook: 'clickShareBook',
  clickClearCache: 'clickClearCache',
  clickCopyBookUrl: 'clickCopyBookUrl',
  clickCopyTocUrl: 'clickCopyTocUrl',
  clickCopyPlayUrl: 'clickCopyPlayUrl',
  clickBookLabel: 'clickBookLabel',
  longClickBookLabel: 'longClickBookLabel',
  addBookShelf: 'addBookShelf',
  delBookShelf: 'delBookShelf',
  saveRead: 'saveRead',
  startRead: 'startRead',
  endRead: 'endRead',
  startShelfRefresh: 'startShelfRefresh',
  endShelfRefresh: 'endShelfRefresh',
} as const;

export type SourceCallbackEvent =
  (typeof SOURCE_CALLBACK_EVENTS)[keyof typeof SOURCE_CALLBACK_EVENTS];

export interface SourceCallbackHooks {
  signal?: AbortSignal;
  timeoutMs?: number;
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  openBrowser?: LegadoBrowserHandler;
  onSourceAction?: (action: LegadoJsAction) => void;
}

export interface SourceCallbackInput {
  sourceId: string;
  event: SourceCallbackEvent;
  book?: Book | null;
  chapter?: Chapter | null;
  /** 按钮类事件附带的输入值（如点击标签名） */
  result?: string | null;
  hooks?: SourceCallbackHooks;
}

export interface SourceCallbackResult {
  /** 是否实际执行了 callBackJs（未开启 eventListener 或未配置脚本时为 false） */
  called: boolean;
  /** 回调返回值是否允许继续执行原操作（无回调或失败时为 true） */
  proceed: boolean;
  error: string | null;
}

/** 对齐 String.isTrue：空白 / null 为 false，false/no/not/0/0.0 为 false，其余为 true */
export function isLegadoTrueText(text: string): boolean {
  const trimmed = text.trim();

  if (!trimmed || trimmed === 'null') {
    return false;
  }

  return !/^(?:false|no|not|0|0\.0)$/i.test(trimmed);
}

function buildCallbackBookContext(
  book: Book,
  chapter: Chapter | undefined,
  fallbackBookType: number,
): Record<string, unknown> {
  const storedType = validateLegadoBookType(book.sourceType);

  return createLegadoBookContext({
    bookUrl: book.originUrl,
    tocUrl: book.tocUrl ?? book.originUrl ?? null,
    name: book.title,
    author: book.author,
    kind: book.kind ?? null,
    coverUrl: book.coverUrl,
    intro: book.intro,
    latestChapterTitle: book.latestChapterTitle,
    totalChapterNum: book.totalChapters,
    wordCount: book.wordCount,
    durChapterIndex: chapter?.index,
    durChapterTitle: chapter?.title,
    type: storedType ?? fallbackBookType,
  });
}

function buildCallbackChapterContext(
  chapter: Chapter,
  book: Book | null | undefined,
): Record<string, unknown> {
  return createLegadoChapterContext({
    url: chapter.url,
    title: chapter.title,
    baseUrl: book?.originUrl ?? '',
    bookUrl: book?.originUrl ?? '',
    index: chapter.index,
    tag: chapter.chapterUpdatedAt,
    ...chapterScriptExtras(chapter),
  });
}

/** 使用已加载的书源运行时执行一次回调（调用前已确认 eventListener 与 callBackJs 可用） */
async function runSourceCallbackWithRuntime(
  runtime: SourceRuntime,
  jsStr: string,
  input: SourceCallbackInput,
): Promise<SourceCallbackResult> {
  const sourceId = input.sourceId?.trim() ?? '';

  try {
    const fallbackBookType = legadoBookTypeOf(runtime.config.bookSourceType);
    const bookContext = input.book
      ? buildCallbackBookContext(input.book, input.chapter ?? undefined, fallbackBookType)
      : null;
    const chapterContext = input.chapter
      ? buildCallbackChapterContext(input.chapter, input.book ?? null)
      : null;

    const result = await runSourceScript(runtime, jsStr, {
      values: {
        event: input.event,
        result: input.result ?? null,
        book: bookContext ?? undefined,
        chapter: chapterContext ?? undefined,
      },
      persist: true,
      signal: input.hooks?.signal,
      timeoutMs: input.hooks?.timeoutMs,
      onOpenUrl: input.hooks?.onOpenUrl,
      openBrowser: input.hooks?.openBrowser,
      onSourceAction: input.hooks?.onSourceAction,
      onLog: () => undefined,
    });

    // 对齐 SourceCallBack.callBackBtn：脚本返回 isTrue 时跳过原操作，
    // 因此这里的 proceed 取反，调用方仅在 proceed 为 true 时继续原操作
    return {
      called: true,
      proceed: !isLegadoTrueText(scriptValueToText(result.value)),
      error: null,
    };
  } catch (error) {
    const message = getErrorMessage(error);

    logger.warn('[source-callback] 书源事件回调执行失败', {
      sourceId,
      event: input.event,
      error: message,
    });

    return { called: true, proceed: true, error: message };
  }
}

/**
 * 统一事件派发入口。
 *
 * 生命周期钩子与详情页/阅读页交互点都走这里；调用方按 proceed 决定是否跳过原操作。
 * 回调失败只记录日志，不向上抛出，也不阻断原操作。
 */
export async function dispatchSourceCallback(
  input: SourceCallbackInput,
): Promise<SourceCallbackResult> {
  const sourceId = input.sourceId?.trim() ?? '';

  if (!sourceId) {
    return { called: false, proceed: true, error: null };
  }

  try {
    const runtime = await loadSourceRuntime(sourceId);

    if (!runtime.config.eventListener) {
      return { called: false, proceed: true, error: null };
    }

    const jsStr = getLegadoCallBackJs(runtime.config);

    if (!jsStr) {
      return { called: false, proceed: true, error: null };
    }

    return await runSourceCallbackWithRuntime(runtime, jsStr, input);
  } catch (error) {
    const message = getErrorMessage(error);

    logger.warn('[source-callback] 书源事件回调执行失败', {
      sourceId,
      event: input.event,
      error: message,
    });

    return { called: true, proceed: true, error: message };
  }
}

export interface DispatchSourceCallbacksOptions {
  /** 统一回调脚本超时，未设置时使用解释器默认超时 */
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 派发下一个回调前检查是否已取消 */
  shouldCancel?: () => boolean;
}

/**
 * 串行派发一组书源事件回调，同一书源的配置只加载一次。
 *
 * 用于书架刷新结束等批量派发的场景：按 sourceId 过滤未开启监听或
 * 未配置 callBackJs 的书源，回调脚本依次执行，避免并发查库与写会话。
 */
export async function dispatchSourceCallbacks(
  inputs: SourceCallbackInput[],
  options: DispatchSourceCallbacksOptions = {},
): Promise<void> {
  const sources = new Map<string, { runtime: SourceRuntime; jsStr: string } | null>();

  for (const input of inputs) {
    if (options.shouldCancel?.()) {
      return;
    }

    const sourceId = input.sourceId?.trim() ?? '';

    if (!sourceId) {
      continue;
    }

    if (!sources.has(sourceId)) {
      try {
        const runtime = await loadSourceRuntime(sourceId);
        const jsStr = runtime.config.eventListener ? getLegadoCallBackJs(runtime.config) : '';
        sources.set(sourceId, jsStr ? { runtime, jsStr } : null);
      } catch (error) {
        logger.warn('[source-callback] 书源事件回调执行失败', {
          sourceId,
          event: input.event,
          error: getErrorMessage(error),
        });
        sources.set(sourceId, null);
      }
    }

    const source = sources.get(sourceId);

    if (!source) {
      continue;
    }

    const hooks: SourceCallbackHooks | undefined =
      options.timeoutMs === undefined && options.signal === undefined
        ? input.hooks
        : {
            ...input.hooks,
            signal: options.signal ?? input.hooks?.signal,
            timeoutMs: options.timeoutMs ?? input.hooks?.timeoutMs,
          };

    await runSourceCallbackWithRuntime(source.runtime, source.jsStr, { ...input, hooks });
  }
}

/** 不关心是否跳过原操作的场景使用的便捷入口 */
export function notifySourceCallback(input: SourceCallbackInput): void {
  void dispatchSourceCallback(input).catch(() => undefined);
}

export interface SourcePayActionInput {
  sourceId: string;
  book?: Book | null;
  chapter?: Chapter | null;
  hooks?: SourceCallbackHooks;
}

export interface SourcePayActionResult {
  hasPayAction: boolean;
  /** 书源返回的可打开地址（对齐 ReadBookActivity 的绝对地址分支） */
  url: string | null;
  /** 书源返回 true：购买成功，宿主应清缓存并刷新本章 */
  success: boolean;
  message: string;
}

/** 读取书源是否配置了 payAction，供阅读菜单决定是否显示购买/解锁入口 */
export async function hasSourcePayAction(sourceId: string): Promise<boolean> {
  if (!sourceId?.trim()) {
    return false;
  }

  try {
    const runtime = await loadSourceRuntime(sourceId);

    return Boolean(getLegadoPayAction(runtime.config));
  } catch {
    return false;
  }
}

/** 读取书源是否开启自定义按钮（customButton），供详情页与阅读页决定是否显示入口 */
export async function hasSourceCustomButton(sourceId: string): Promise<boolean> {
  if (!sourceId?.trim()) {
    return false;
  }

  try {
    const runtime = await loadSourceRuntime(sourceId);

    return runtime.config.customButton === true;
  } catch {
    return false;
  }
}

async function resolvePayActionScript(
  runtime: SourceRuntime,
  payAction: string,
  bookContext: Record<string, unknown> | null,
  chapterContext: Record<string, unknown> | null,
  chapter: Chapter | null | undefined,
  book: Book | null | undefined,
  hooks?: SourceCallbackHooks,
): Promise<string> {
  const inline = extractLoginUiJs(payAction);

  if (inline !== null) {
    return inline;
  }

  if (!hasUrlTemplate(payAction)) {
    return payAction;
  }

  const runner = createRuleRunner(runtime, hooks);
  const inlineCharset = readOptionCharset(splitUrlOptions(payAction).options) ?? '';
  const rendered = await renderUrlTemplate(payAction, {
    runner,
    url: payAction,
    baseUrl: chapter?.url ?? book?.originUrl ?? runtime.source.url,
    book: bookContext ?? undefined,
    chapter: chapterContext ?? undefined,
    infoMap: runtime.state.infoMap,
    charset: inlineCharset || runtime.config.charset || null,
    missingRunner: 'keep',
  });

  return rendered.text || payAction;
}

/**
 * 执行 ruleContent.payAction。
 *
 * 书源返回绝对地址时交给调用方打开网页；返回 true 时视为购买成功，
 * 调用方应清除本章缓存并重新抓取正文。
 */
export async function runSourcePayAction(
  input: SourcePayActionInput,
): Promise<SourcePayActionResult> {
  const sourceId = input.sourceId?.trim() ?? '';

  if (!sourceId) {
    return { hasPayAction: false, url: null, success: false, message: '缺少书源标识' };
  }

  const runtime = await loadSourceRuntime(sourceId);
  const payAction = getLegadoPayAction(runtime.config);

  if (!payAction) {
    return { hasPayAction: false, url: null, success: false, message: '书源没有配置购买操作' };
  }

  const fallbackBookType = legadoBookTypeOf(runtime.config.bookSourceType);
  const bookContext = input.book
    ? buildCallbackBookContext(input.book, input.chapter ?? undefined, fallbackBookType)
    : null;
  const chapterContext = input.chapter
    ? buildCallbackChapterContext(input.chapter, input.book ?? null)
    : null;
  const script = await resolvePayActionScript(
    runtime,
    payAction,
    bookContext,
    chapterContext,
    input.chapter,
    input.book,
    input.hooks,
  );

  if (/^https?:\/\//i.test(script.trim())) {
    return { hasPayAction: true, url: script.trim(), success: false, message: '' };
  }

  const result = await runSourceScript(runtime, script, {
    values: {
      book: bookContext ?? undefined,
      chapter: chapterContext ?? undefined,
      title: input.chapter?.title ?? '',
      baseUrl: input.chapter?.url ?? '',
      result: null,
      src: undefined,
    },
    persist: true,
    signal: input.hooks?.signal,
    timeoutMs: input.hooks?.timeoutMs,
    onOpenUrl: input.hooks?.onOpenUrl,
    openBrowser: input.hooks?.openBrowser,
    onSourceAction: input.hooks?.onSourceAction,
    onLog: () => undefined,
  });
  const text = scriptValueToText(result.value).trim();

  if (/^https?:\/\//i.test(text)) {
    return { hasPayAction: true, url: text, success: false, message: '' };
  }

  return {
    hasPayAction: true,
    url: null,
    success: isLegadoTrueText(text),
    message: '',
  };
}
