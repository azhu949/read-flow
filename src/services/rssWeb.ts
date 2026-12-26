import { maskSensitiveResponse } from '@/engine/legado-js/transport';

import type { RssSource } from './rssSources';

type ResourcePolicy = Pick<RssSource, 'contentWhitelist' | 'contentBlacklist'>;

function splitRules(text: string) {
  return text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
}

/** ReadRssActivity 优先使用非空黑名单，按前缀或完整正则匹配。 */
export function rssResourcePolicy(source: ResourcePolicy) {
  const blacklist = splitRules(source.contentBlacklist);
  const deny = blacklist.length > 0;
  const rules = deny ? blacklist : splitRules(source.contentWhitelist);
  const filters = new Set<string>();
  const matchers = rules.map((prefix) => {
    const literal = '^' + prefix.replace(/[.*+?^{}$()|[\]\\]/g, '\\$&');
    try {
      const regex = new RegExp('^(?:' + prefix + ')$');
      if (/^https?:\/\//i.test(prefix)) filters.add(literal);
      filters.add((prefix.startsWith('^') ? '' : '^') + prefix + (prefix.endsWith('$') ? '' : '$'));
      return (url: string) => url.startsWith(prefix) || regex.test(url);
    } catch {
      filters.add(literal);
      return (url: string) => url.startsWith(prefix);
    }
  });
  const allows = (url: string) => !rules.length || matchers.some((test) => test(url)) !== deny;
  if (!rules.length) return { allows, encoded: undefined };

  // WKContentRuleList 在请求子资源前执行，不依赖网页 JS 和 DOM 加载时机。
  const actions = Array.from(filters, (pattern) => ({
    trigger: { 'url-filter': pattern, 'url-filter-is-case-sensitive': true },
    action: { type: deny ? 'block' : 'ignore-previous-rules' },
  }));
  if (!deny)
    actions.unshift({
      trigger: { 'url-filter': '^https?://', 'url-filter-is-case-sensitive': true },
      action: { type: 'block' },
    });
  return { allows, encoded: JSON.stringify(actions) };
}

export function styleRssHtml(html: string, css: string, start = false) {
  const marker = start ? '<meta name="readflow-rss-start" content="1">' : '';
  const viewport = /<meta\s+[^>]*name=["']?viewport/i.test(html)
    ? ''
    : '<meta name="viewport" content="width=device-width, initial-scale=1">';
  const extra = marker + viewport;
  const style =
    extra + (css.trim() ? '<style>' + css.replace(/<\/style/gi, '<\\/style') + '</style>' : '');
  return /<\/head\s*>/i.test(html)
    ? html.replace(/<\/head\s*>/i, (end) => style + end)
    : /<html\b[^>]*>/i.test(html)
      ? html.replace(/<html\b[^>]*>/i, (open) => open + '<head>' + style + '</head>')
      : '<!DOCTYPE html><html><head>' + style + '</head><body>' + html + '</body></html>';
}

const ARTICLES_BRIDGE = `(function(){
  if (window.top !== window) return;
  var java = window.java || (window.java = {});
  java.navigateToArticles = function(value) {
    if (value != null && typeof value !== 'string') return;
    window.ReactNativeWebView.postMessage(JSON.stringify({type:'rss.articles',sortUrl:value || ''}));
  };
})();`;

export function readRssArticlesMessage(raw: string): string | null {
  if (raw.length > 16384 || !raw.includes('rss.articles')) return null;
  try {
    const message = JSON.parse(raw);
    return message?.type === 'rss.articles' && typeof message.sortUrl === 'string'
      ? message.sortUrl.trim()
      : null;
  } catch {
    return null;
  }
}

const WEB_LOG_BRIDGE = `(function(){
  var count = 0;
  ['log','info','warn','error'].forEach(function(level){
    var original = console[level];
    console[level] = function(){
      original.apply(console, arguments);
      if (++count > 80) return;
      try {
        var text = Array.prototype.map.call(arguments, String).join(' ').slice(0,1200);
        window.ReactNativeWebView.postMessage(JSON.stringify({type:'rss.log',level:level,text:text}));
      } catch (_) {}
    };
  });
})();`;

function wrapped(script: string) {
  return script.trim()
    ? '(function(){try{\n' + script + '\n}catch(e){console.error(String(e))}})();\n'
    : '';
}

export function rssWebScripts(
  source: RssSource,
  start: boolean,
): { injectedJavaScriptBeforeContentLoaded?: string; injectedJavaScript?: string } {
  if (!source.enableJs) return {};
  const before =
    ARTICLES_BRIDGE + (source.showWebLog ? WEB_LOG_BRIDGE : '') + wrapped(source.preloadJs);
  const initial =
    start && source.startJs.trim()
      ? 'if(document.querySelector(\'meta[name="readflow-rss-start"]\')){' +
        wrapped(source.startJs) +
        '}'
      : '';
  const after = initial + wrapped(source.injectJs);
  return {
    injectedJavaScriptBeforeContentLoaded: before ? before + '\ntrue;' : undefined,
    injectedJavaScript: after ? after + '\ntrue;' : undefined,
  };
}

export function readRssWebLog(raw: string): string | null {
  if (raw.length > 5000) return null;
  try {
    const event = JSON.parse(raw);
    if (
      event?.type !== 'rss.log' ||
      typeof event.text !== 'string' ||
      !['log', 'info', 'warn', 'error'].includes(event.level)
    )
      return null;
    const text = event.text.slice(0, 1200).replace(/[\r\n]+/g, ' ');
    if (/(?:cookie|password|authorization|token|secret|session|密码)\s*["']?\s*[:=]/i.test(text)) {
      return '[' + event.level + '] 已隐藏敏感网页日志';
    }
    return '[' + event.level + '] ' + maskSensitiveResponse(text);
  } catch {
    return null;
  }
}
