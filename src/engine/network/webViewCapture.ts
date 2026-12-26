import { compileJavaRegex } from '../rule/javaRegex';
import type { SourceWebViewRequest, SourceWebViewResult } from './webView';

/** 每次请求只编译一次。整串匹配时仍允许正则引擎回溯到更长的备选分支。 */
function compileMatcher(pattern?: string) {
  if (!pattern?.trim()) return undefined;
  const regex = compileJavaRegex(`^(?:${pattern})$`);
  return (url: string) => {
    regex.lastIndex = 0;
    return regex.test(url);
  };
}

function navigationKey(url: string): string {
  try {
    return new URL(url).href;
  } catch {
    // Hermes 不支持完整 URL API 时，仍识别 WebKit 给站点根路径补上的斜杠。
    return url.replace(/^(https?:\/\/[^/?#]+)(?=[?#]|$)/i, '$1/');
  }
}

/**
 * 在主文档开始时注册。资源可以先于 load 到达，脚本则在 load 后按书源延时执行一次。
 * fetch、XHR 与媒体可能一直不结束，不能只等 Resource Timing 的完成记录。
 */
function buildCaptureScript(request: SourceWebViewRequest, observeResources: boolean): string {
  const run = request.js?.trim()
    ? `timer = setTimeout(function () {
        try {
          var result = (0, eval)(${JSON.stringify(request.js)});
          if (result && typeof result.then === 'function') {
            Promise.resolve(result).catch(function (error) { post('error', String(error)); });
          }
          post('page');
        } catch (error) {
          post('error', String(error));
        }
      }, ${100 + (request.delayMs ?? 0)});`
    : '';

  return `(function () {
    var doc = Date.now() + '-' + Math.random();
    var stopped = false, timer, poll, observer;
    function post(kind, value) {
      if (stopped) return;
      var message = {type: 'rf-capture', doc: doc, kind: kind, value: value, url: location.href};
      try { message.cookie = document.cookie; } catch (_) {}
      window.ReactNativeWebView.postMessage(JSON.stringify(message));
    }
    post('start');
    window.addEventListener('pagehide', function () {
      post('end');
      stopped = true;
      clearTimeout(timer);
      clearInterval(poll);
      if (observer) observer.disconnect();
    }, {once: true});
    window.addEventListener('load', function () {
      post('page');
      ${run}
    }, {once: true});
    ${observeResources ? RESOURCE_OBSERVER : ''}
  })(); true;`;
}

const RESOURCE_OBSERVER = `
  var seen = new Set();
  function resource(value) {
    if (!value || stopped) return;
    try {
      var url = new URL(value, document.baseURI).href;
      if (!seen.has(url)) {
        seen.add(url);
        post('resource', url);
      }
    } catch (_) {}
  }
  function scan() {
    if (window.performance && typeof performance.getEntriesByType === 'function') {
      performance.getEntriesByType('resource').forEach(function (entry) { resource(entry.name); });
    }
  }
  try {
    observer = new PerformanceObserver(function (list) {
      list.getEntries().forEach(function (entry) { resource(entry.name); });
    });
    observer.observe({entryTypes: ['resource']});
  } catch (_) {
    poll = setInterval(scan, 250);
  }
  scan();
  window.addEventListener('load', scan, {once: true});
  document.addEventListener('loadstart', function (event) {
    var item = event.target;
    if (item instanceof HTMLMediaElement) resource(item.currentSrc || item.src);
  }, true);
  var fetch = window.fetch;
  if (fetch) window.fetch = function (input) {
    var response = fetch.apply(this, arguments);
    resource(typeof Request !== 'undefined' && input instanceof Request ? input.url : input);
    return response;
  };
  var xhr = XMLHttpRequest.prototype, open = xhr.open, send = xhr.send;
  var urls = new WeakMap();
  xhr.open = function (method, url) {
    var result = open.apply(this, arguments);
    urls.set(this, url);
    return result;
  };
  xhr.send = function () {
    var result = send.apply(this, arguments);
    resource(urls.get(this));
    return result;
  };
`;

export function createWebViewCapture(
  request: SourceWebViewRequest,
  resolve: (result: SourceWebViewResult) => void,
  reject: (error: Error) => void,
) {
  const resource = compileMatcher(request.sourceRegex);
  const redirect = compileMatcher(request.overrideUrlRegex);
  if (!resource && !redirect) return undefined;

  const initial = navigationKey(request.url || 'about:blank');
  let pageUrl = request.url || 'about:blank';
  let cookie: string | undefined;
  let documentId: string | undefined;
  let initialLoad = true;

  function shouldStart(url: string, isTopFrame = true): boolean {
    if (!redirect || !isTopFrame || !url) return true;
    if (initialLoad && (navigationKey(url) === initial || url === 'about:blank')) {
      return true;
    }
    initialLoad = false;
    if (!redirect(url)) return true;
    // 目标页尚未加载，Cookie 属于发起跳转的页面。
    resolve({ url: pageUrl, body: url, cookie });
    return false;
  }

  return {
    script: buildCaptureScript(request, !!resource),
    shouldStart,
    message(data: Record<string, unknown>) {
      if (
        data.type !== 'rf-capture' ||
        typeof data.doc !== 'string' ||
        typeof data.url !== 'string'
      ) {
        return;
      }
      if (data.kind === 'start') {
        // 部分服务端重定向只通过最终文档地址可见。
        if (!shouldStart(data.url)) return;
        initialLoad = false;
        documentId = data.doc;
      }
      if (documentId !== data.doc) return;
      if (data.kind === 'end') {
        documentId = undefined;
        return;
      }
      pageUrl = data.url;
      cookie = typeof data.cookie === 'string' ? data.cookie : undefined;
      if (data.kind === 'error') {
        reject(new Error(String(data.value || 'WebView 脚本执行失败')));
      } else if (
        data.kind === 'resource' &&
        typeof data.value === 'string' &&
        resource?.(data.value)
      ) {
        resolve({ url: pageUrl, body: data.value, cookie });
      }
    },
  };
}
