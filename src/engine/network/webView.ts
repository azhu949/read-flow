import { AppError } from '@/utils/errors';

/**
 * 后台 WebView 执行抽象。
 *
 * Legado 的 java.webView 与 URL 选项里的 webView 依赖一个不可见的 WebView：
 * 加载页面、等脚本渲染完，再执行 JS 或嗅探资源地址。引擎层只定义协议与
 * 注册入口，真正的执行由应用根布局挂载的宿主组件注册进来。
 */

export interface SourceWebViewRequest {
  /** 要加载的网页地址；只传 html 时作为页面 baseUrl */
  url?: string;
  /** 直接加载的 HTML 内容，优先于 url */
  html?: string;
  /** 页面加载完成后执行的 JS 表达式，未传时返回整个页面源码 */
  js?: string;
  /** 加载 URL 时携带的请求头（包含 Cookie 与 User-Agent） */
  headers?: Record<string, string>;
  /** 页面加载完成后额外等待的毫秒数 */
  delayMs?: number;
  /** 嗅探资源地址的正则，对应 webViewGetSource */
  sourceRegex?: string;
  /** 嗅探跳转地址的正则，对应 webViewGetOverrideUrl */
  overrideUrlRegex?: string;
  /** 单次执行超时（毫秒） */
  timeoutMs?: number;
  /** 优先使用缓存，对齐 Legado 参数 */
  cacheFirst?: boolean;
  /** @webjs 规则模式：页面里的 window.result 初值（JSON 文本） */
  result?: string;
  /** @webjs 规则模式：对齐 BackstageWebView isRule，注入 java/source/cache 声明 */
  isRule?: boolean;
  /** @webjs 规则模式：注入给页面 source.getKey() 的书源地址 */
  sourceUrl?: string;
  /** 外部取消信号：中止后宿主立即卸载 WebView 并拒绝本次执行 */
  signal?: AbortSignal;
}

export interface SourceWebViewResult {
  /** 页面最终地址 */
  url: string;
  /** JS 执行结果，或首个匹配的地址。捕获一直未命中时以超时错误结束。 */
  body: string;
  /** 页面 document.cookie，供写回 CookieJar */
  cookie?: string;
}

export type SourceWebViewExecutor = (request: SourceWebViewRequest) => Promise<SourceWebViewResult>;

const WEB_VIEW_DELAY_LIMIT = 30_000;

let executor: SourceWebViewExecutor | null = null;

export function setSourceWebViewExecutor(next: SourceWebViewExecutor | null): void {
  executor = next;
}

export function hasSourceWebViewExecutor(): boolean {
  return executor !== null;
}

export async function runSourceWebView(
  request: SourceWebViewRequest,
): Promise<SourceWebViewResult> {
  if (request.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  if (!executor) {
    throw new AppError('RULE_UNSUPPORTED', '当前环境没有可用的 WebView，请在应用内使用该功能');
  }

  const result = await executor(request);

  if (request.signal?.aborted) {
    throw new AppError('CANCELLED', '已停止测试');
  }

  return result;
}

/** 解析 Legado 规则选项里的 webView 开关（支持布尔、数字与字符串写法） */
export function isWebViewEnabled(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }

  if (typeof value === 'number') {
    return value !== 0;
  }

  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    return trimmed !== '' && trimmed !== 'false' && trimmed !== '0';
  }

  return false;
}

/** 解析 webViewDelayTime，范围 0 到 30 秒 */
export function parseWebViewDelay(value: unknown): number {
  let delay = 0;

  if (typeof value === 'number' && Number.isFinite(value)) {
    delay = value;
  } else if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());

    if (Number.isFinite(parsed)) {
      delay = parsed;
    }
  }

  return Math.min(Math.max(Math.floor(delay), 0), WEB_VIEW_DELAY_LIMIT);
}
