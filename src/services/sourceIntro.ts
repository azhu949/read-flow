import { splitUrlOptions } from '@/engine/legado-js/urlOptions';
import { getOrigin, resolveRuleUrl } from '@/engine/network/url';
import { extractFieldAsync } from '@/engine/rule/script';
import { legadoBookTypeOf } from '@/engine/source/legadoConfig';
import { bindBookUrlId, isNumericBookId } from '@/engine/source/legadoIntro';
import { AppError } from '@/utils/errors';

import { createRuleRunner, loadSourceRuntime } from './sourceScript';

/** 点击时按当前书源的书籍列表规则构造详情请求，保留规则生成的请求选项。 */
export async function resolveIntroBook(sourceId: string, id: string, signal?: AbortSignal) {
  const checkCancelled = () => {
    if (signal?.aborted) throw new AppError('CANCELLED', '已取消打开书籍');
  };
  checkCancelled();
  if (!isNumericBookId(id)) throw new AppError('VALIDATION_FAILED', '无效的站内书籍编号');
  const runtime = await loadSourceRuntime(sourceId);
  checkCancelled();
  const { ruleSearch, ruleExplore, bookSourceType } = runtime.config;
  const rule = ruleSearch.bookUrl?.trim() || ruleExplore.bookUrl?.trim();
  if (!rule) throw new AppError('RULE_UNSUPPORTED', '书源缺少详情地址规则');
  const baseUrl = runtime.source.url;
  // 只把数字 ID 作为 JSON 条目交给已导入的规则。条目变量不写回当前书的会话。
  const runner = createRuleRunner(runtime, { signal });
  const value = { id };
  const raw = (
    await extractFieldAsync(
      { kind: 'json', value },
      bindBookUrlId(rule, value),
      { baseUrl, runner },
      { mergeHtmlValues: false },
    )
  )?.trim();
  checkCancelled();
  if (!raw || runner.takeErrors?.().length) {
    throw new AppError('RULE_UNSUPPORTED', '书源未能生成详情地址');
  }
  const { url } = splitUrlOptions(raw);
  const origin = getOrigin(baseUrl).toLowerCase();
  const target = resolveRuleUrl(baseUrl, url);
  if (
    !origin ||
    getOrigin(target).toLowerCase() !== origin ||
    !url ||
    /^\d+$/.test(url) ||
    /[\\\s]|@js:|<js>|\{\{/i.test(url)
  ) {
    throw new AppError('VALIDATION_FAILED', '书源未返回有效的同站详情地址');
  }
  return { bookUrl: target + raw.slice(url.length), bookType: legadoBookTypeOf(bookSourceType) };
}
