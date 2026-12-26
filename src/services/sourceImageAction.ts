/**
 * 正文图片点击动作执行服务。
 *
 * 对齐 Legado 图片参数 click / js 的两种语义：
 * - `click`：source 级 js（java === source === sourceApi），可访问书源登录态与 Cookie，
 *   脚本里的 result 是图片完整 src（含参数），与参考 taskImgClick 的 runEval(action.click, src) 一致；
 * - `js`：规则级 js，baseUrl 为章节地址，绑定 book / chapter，result 是去掉参数的图片地址，
 *   与参考 rule.jsEval(action.js, action.url) 一致。
 *
 * 脚本异常统一捕获为 { ok: false, error }，只记日志、不向上抛出，避免影响阅读。
 */

import type { LegadoBrowserPageOptions, LegadoJsAction } from '@/engine/legado-js/types';
import { parseLegadoImageParams } from '@/engine/source/legadoImageParams';
import type { Book, Chapter } from '@/domain';
import { AppError, getErrorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';

import { buildOnlineBookContext, buildOnlineChapterContext } from './onlineBook';
import { appendSourceDebugLog } from './sourceDebugLogs';
import { flushSourceRuntime, loadSourceRuntime, runSourceScript } from './sourceScript';

export interface SourceImageActionHooks {
  /** 书源脚本提示（java.toast / java.longToast） */
  onToast?: (message: string) => void;
  /** 书源脚本触发宿主动作的回调（refreshExplore / searchBook / reLoginView 等） */
  onSourceAction?: (action: LegadoJsAction) => void;
  /** 打开书源网页浏览，未传时走全局网页弹层 */
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  /** 外部取消信号 */
  signal?: AbortSignal;
}

export interface SourceImageActionInput {
  /** 书源 id */
  sourceId: string;
  /** 图片完整 src（地址 + 参数，例如 `https://a.com/1.jpg,{click:"..."}`） */
  src: string;
  book?: Book;
  chapter?: Chapter;
  hooks?: SourceImageActionHooks;
}

export interface SourceImageActionResult {
  ok: boolean;
  /** 是否为外部取消信号中止（此时不视为失败，也不写错误日志） */
  cancelled?: boolean;
  /** 脚本执行期间触发的宿主动作（按调用顺序去重） */
  actions: LegadoJsAction[];
  error: string | null;
}

function isDuplicateAction(actions: readonly LegadoJsAction[], action: LegadoJsAction): boolean {
  return actions.some(
    (item) =>
      item.type === action.type &&
      (item.type !== 'searchBook' ||
        (action.type === 'searchBook' &&
          item.key === action.key &&
          item.searchScope === action.searchScope)),
  );
}

/**
 * 解析图片 src 并按 click / js 执行书源脚本。
 * 没有参数或参数里既无 click 又无 js 时返回 ok: false，不触网。
 */
export async function runSourceImageAction(
  input: SourceImageActionInput,
): Promise<SourceImageActionResult> {
  const actions: LegadoJsAction[] = [];
  const collectAction = (action: LegadoJsAction): void => {
    if (!isDuplicateAction(actions, action)) {
      actions.push(action);
    }

    input.hooks?.onSourceAction?.(action);
  };

  try {
    const sourceId = (input.sourceId ?? '').trim();

    if (!sourceId) {
      return { ok: false, actions, error: '缺少书源标识' };
    }

    const parsed = parseLegadoImageParams(input.src ?? '');

    if (!parsed) {
      return { ok: false, actions, error: '图片地址里没有参数（不是可点击图片）' };
    }

    const click = parsed.click?.trim() ?? '';
    const js = parsed.js?.trim() ?? '';

    if (!click && !js) {
      return { ok: false, actions, error: '图片参数里没有 click / js' };
    }

    const runtime = await loadSourceRuntime(sourceId);

    try {
      const bookContext = input.book
        ? buildOnlineBookContext(input.book, input.chapter)
        : undefined;
      // 章节上下文沿用在线阅读的 chapter 对象，保证变量表字段一致
      const chapterContext = input.chapter
        ? buildOnlineChapterContext(input.chapter, input.book)
        : undefined;
      const baseUrl = input.chapter?.url ?? '';

      if (click) {
        // click：source 级上下文（java === source === sourceApi），
        // baseUrl 对齐参考 runSourceJs 取书源地址，result 传图片完整 src（含参数）
        await runSourceScript(runtime, click, {
          values: {
            result: input.src,
            ...(bookContext ? { book: bookContext } : {}),
            ...(chapterContext ? { chapter: chapterContext } : {}),
            baseUrl: runtime.source.url,
          },
          persist: false,
          signal: input.hooks?.signal,
          onOpenUrl: input.hooks?.onOpenUrl,
          onToast: input.hooks?.onToast,
          onSourceAction: collectAction,
        });

        return { ok: true, actions, error: null };
      }

      // js：规则级上下文，baseUrl 固定为章节地址（参考 AnalyzeRule.setBaseUrl(chapter.url)），
      // result 传去掉参数的图片地址
      await runSourceScript(runtime, js, {
        values: {
          result: parsed.url,
          ...(bookContext ? { book: bookContext } : {}),
          ...(chapterContext ? { chapter: chapterContext } : {}),
          baseUrl,
        },
        persist: false,
        signal: input.hooks?.signal,
        onOpenUrl: input.hooks?.onOpenUrl,
        onToast: input.hooks?.onToast,
        onSourceAction: collectAction,
      });

      return { ok: true, actions, error: null };
    } finally {
      await flushSourceRuntime(runtime).catch(() => undefined);
    }
  } catch (error) {
    // 切章、离开阅读页、再次点击图片等会主动中止脚本，取消不是执行失败
    if (
      input.hooks?.signal?.aborted === true ||
      (error instanceof AppError && error.code === 'CANCELLED')
    ) {
      return { ok: true, cancelled: true, actions, error: null };
    }

    const message = getErrorMessage(error);

    logger.warn('[sourceImageAction] 图片点击脚本执行失败：', message);
    void appendSourceDebugLog({
      sourceId: (input.sourceId ?? '').trim(),
      level: 'error',
      message: `图片点击脚本执行失败：${message}`,
      detail: (input.src ?? '').slice(0, 800),
    }).catch(() => undefined);

    return { ok: false, actions, error: message };
  }
}
