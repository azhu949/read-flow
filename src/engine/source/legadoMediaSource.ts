/**
 * 音视频书源的正文地址二次解析（缺口 102，对齐 Legado AnalyzeUrl 对播放地址的分析）。
 *
 * Android 的音频 / 视频正文结果会再交给 `AnalyzeUrl(mUrl, source, ruleData = book, chapter)`
 * 分析一次（AudioPlay / VideoPlay）：`{{...}}` 模板与 `<js>` / `@js:` 片段先求值
 * （AnalyzeUrl.replaceKeyPageJs → analyzeJs），地址部分按 baseUrl 绝对化（analyzeUrl），
 * `,{...}` 选项里的 header 等由播放侧读取。这里只做规则引擎侧的文本处理：
 * - 根元素为 MPD 的清单原样返回，由播放器写缓存文件后播放；
 * - 一行一个地址的多地址正文逐行处理；
 * - 只绝对化地址部分，`,{...}` 选项文本原样保留，content 仍返回含选项的完整文本，
 *   与播放侧 parsePlayUrlSource 拆选项的约定一致。
 */

import { isScriptAbortError } from '@/utils/errors';

import type { LegadoScriptValues } from '../legado-js/types';
import { findUrlOptionsSeparator } from '../legado-js/urlOptions';
import { resolveRuleUrl } from '../network/url';
import type { RuleScriptRunner } from '../rule/script';
import { hasUrlScriptSegments, resolveUrlRule } from './urlRule';
import { renderUrlTemplate } from './urlTemplate';

export interface MediaSourceResolveOptions {
  /** 地址绝对化的基准地址（正文 baseUrl） */
  baseUrl: string;
  /**
   * 规则脚本执行器：提供时求值地址里的 `{{...}}` 模板与 `<js>` / `@js:` 片段；
   * JS 单文件书源没有规则执行器，不传则跳过求值
   */
  runner?: RuleScriptRunner;
  /** 脚本绑定值（book / chapter / baseUrl 等） */
  values?: LegadoScriptValues;
  /** `{{...}}` 模板结果按书源字符集编码 */
  charset?: string | null;
  /** 普通求值异常的回调（记录调试日志）；取消和脚本超时仍上抛 */
  onError?: (message: string) => void;
}

/** 跳过 XML 声明和注释后检查根元素，避免把 HTML 提示和后续地址一起当作清单。 */
export function isMediaManifestText(text: string): boolean {
  let root = text.trimStart();
  while (root.startsWith('<?') || root.startsWith('<!--')) {
    const closing = root.startsWith('<?') ? '?>' : '-->';
    const end = root.indexOf(closing);
    if (end < 0) return false;
    root = root.slice(end + closing.length).trimStart();
  }
  return /^<(?:[\w.-]+:)?MPD(?=[\s/>])/i.test(root);
}

/** 拆出一行地址里 `,{...}` 选项之前的地址部分；选项文本（含前导逗号）原样保留 */
export function splitMediaUrlLine(line: string): { head: string; tail: string } {
  // 模板感知的选项切分：`{{..., {...}}` 里的逗号不会被当成选项分隔符
  const index = findUrlOptionsSeparator(line, true);

  return index < 0
    ? { head: line, tail: '' }
    : { head: line.slice(0, index), tail: line.slice(index) };
}

function mediaErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 旧缓存可能已把站点提示拼进章节路径，选资源时也要识别这些占位行。 */
export function isMediaPlaceholder(address: string): boolean {
  return /(?:^|\/)(?:loading(?:\.{2,}|…+)|(?:正在加载|加载中|会员专享|请先登录|请先购买|暂无资源|暂无播放地址)[.。…！!]*)$/i.test(
    address,
  );
}

/** 提示文字保留原样，避免将其补成可播放的 HTTP 地址。 */
export function resolveMediaAddress(line: string, baseUrl: string): string {
  const { head, tail } = splitMediaUrlLine(line);
  const address = head.trim();
  if (!address || /[<>\r\n]/.test(address) || isMediaPlaceholder(address)) return line;
  if (/\s+https?:\/\//i.test(address) || /^loading$/i.test(address)) return line;

  // 允许相对文件名、路径、查询串和无扩展名的资源标识。
  const looksLikePath = /[/?#.]|^[\w%~-]+$/.test(address);
  if (!looksLikePath || /^(?:error|undefined|null|false|forbidden|unauthorized)$/i.test(address)) {
    return line;
  }
  return (resolveRuleUrl(baseUrl, address) || address) + tail;
}

/** 求值地址里的 `{{...}}` 模板；结果整体为空时保留原地址（Legado replaceKeyPageJs 语义） */
async function renderMediaUrlTemplates(
  url: string,
  options: MediaSourceResolveOptions,
  runner: RuleScriptRunner,
): Promise<string> {
  if (!url.includes('{{') || !url.includes('}}')) {
    return url;
  }

  const rendered = await renderUrlTemplate(url, {
    runner,
    url: options.baseUrl,
    baseUrl: options.baseUrl,
    key: options.values?.key,
    page: options.values?.page,
    book: options.values?.book,
    chapter: options.values?.chapter,
    infoMap: options.values?.infoMap,
    charset: options.charset ?? null,
    missingRunner: 'keep',
  });

  return rendered.text !== '' ? rendered.text : url;
}

/** 求值地址里的 `<js>...</js>` / `@js:` 片段（result 绑定为当前地址文本） */
async function resolveMediaUrlScripts(
  url: string,
  options: MediaSourceResolveOptions,
  runner: RuleScriptRunner,
): Promise<string> {
  if (!hasUrlScriptSegments(url)) {
    return url;
  }

  const result = await resolveUrlRule(url, {
    runner,
    values: { ...(options.values ?? {}), baseUrl: options.baseUrl },
  });

  return result.text.trim() ? result.text.trim() : url;
}

/**
 * 解析音视频正文文本：逐行求值模板 / 脚本片段并把地址绝对化，选项原样保留。
 *
 * 清单与空文本跳过解析；普通求值异常时保留原地址并通知 onError，取消与脚本超时上抛。
 */
export async function resolveMediaSourceText(
  raw: string,
  options: MediaSourceResolveOptions,
): Promise<string> {
  const trimmed = raw.trim();

  if (!trimmed || isMediaManifestText(trimmed)) {
    return trimmed;
  }

  const resolvedLines: string[] = [];

  for (const line of trimmed.split(/[\r\n]+/)) {
    if (!line.trim()) {
      continue;
    }

    const resolvedLine = await resolveMediaUrlLine(line.trim(), options);
    // 求值异常时该行按原文返回
    resolvedLines.push(resolvedLine ?? line.trim());
  }

  return resolvedLines.join('\n');
}

/**
 * 解析单行地址：求值模板 / 脚本片段、绝对化地址并保留选项；返回 null 表示求值异常。
 */
async function resolveMediaUrlLine(
  line: string,
  options: MediaSourceResolveOptions,
): Promise<string | null> {
  const { head, tail } = splitMediaUrlLine(line);
  let url = head.trim();
  const runner = options.runner;

  if (runner) {
    try {
      url = await renderMediaUrlTemplates(url, options, runner);
      url = await resolveMediaUrlScripts(url, options, runner);
    } catch (error) {
      if (isScriptAbortError(error)) {
        throw error;
      }

      options.onError?.(`音视频地址模板 / 脚本求值失败，已按原文返回：${mediaErrorMessage(error)}`);
      return null;
    }
  }

  return resolveMediaAddress(url + tail, options.baseUrl);
}
