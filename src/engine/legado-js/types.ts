/**
 * Legado 脚本运行时类型。
 *
 * 书源脚本把网络请求当作同步调用（java.ajax 直接返回响应体），
 * 而 React Native 的 fetch 是异步的，所以这里把「请求」抽象成
 * 可中断、可重放的一次执行单元，由内核负责补齐。
 */

import type { SourceResponseHeaders } from '../network/client';
import type { SourceWebViewRequest, SourceWebViewResult } from '../network/webView';
import type { RuleItem } from '../rule';
import type { ChapterTheme } from './readBookConfig';

export interface LegadoHttpRequest {
  url: string;
  method: 'GET' | 'POST' | 'HEAD';
  headers: Record<string, string>;
  body: string | null;
  /** 读取超时（毫秒）：java.get / head / post 的 timeout 参数或 URL 选项 timeout，未传时跟随网络设置 */
  timeoutMs?: number;
  /**
   * 整体调用超时（毫秒）：java.ajax(url, callTimeout)、ajaxTestAll 与 connect(url, header, callTimeout)
   * 显式传入时生效；未传时由 timeoutMs 派生（见 transport），再没有则跟随网络设置。
   */
  callTimeoutMs?: number;
  /** 规则 URL 选项（,{...}）里声明的字符集，用于请求参数编码与响应解码（可为 escape） */
  charset?: string;
  /** 规则 URL 选项 type：非空时响应体按原始字节的十六进制字符串返回 */
  responseType?: string;
  /** 规则 URL 选项 retry：网络失败重试次数，总尝试次数 max(0, retry)+1 */
  retry?: number;
  /** 规则 URL 选项 bodyJs：拿到响应后执行的脚本，返回值作为响应体 */
  bodyJs?: string;
  /** 规则 URL 选项声明使用 WebView 加载页面获取渲染后的源码 */
  webView?: boolean;
  /** WebView 页面加载完成后的额外等待（毫秒） */
  webViewDelayMs?: number;
  /** WebView 页面加载完成后执行的 JS，用于取回页面内容 */
  webViewJs?: string;
  /** WebView 嗅探资源地址的正则（对应 Legado getStrResponseAwait 的 sourceRegex 参数） */
  sourceRegex?: string;
  /** 后台 WebView 主文档跳转的匹配正则。 */
  overrideUrlRegex?: string;
  /** 规则 URL 选项 followRedirects：false 时不跟随重定向 */
  followRedirects?: boolean;
  /**
   * 规则 URL 选项 dnsIp（别名 resolveIp）解析出的 IP 字面量原串（可逗号分隔多个）。
   *
   * RN 的 fetch 无法指定 DNS，这里只解析校验并携带，不改变实际网络行为。
   */
  dnsIp?: string;
  /**
   * 出站代理地址（URL 选项 proxy 或脚本显式 headers 里的 proxy）。
   *
   * `proxy` 不作为 HTTP 请求头发送；RN 的 fetch 无法指定出站代理，这里只携带。
   */
  proxy?: string;
  /** 规则 URL 选项 serverID：服务器 ID；只携带，不改变实际网络行为 */
  serverID?: number;
  /** 规则 URL 选项 origin：来源标识；只携带，不改变实际网络行为 */
  origin?: string;
  /**
   * 响应体字节上限（仅用于二进制下载）。
   *
   * java.downloadFile / java.cacheFile / queryTTF 会把响应转成十六进制字符串，
   * 体积翻倍后常驻内存；在网络层先按上限拒绝，避免误配地址下载整站备份耗尽内存。
   */
  maxBytes?: number;
  /**
   * 跳过书源限速。
   *
   * 同一逻辑请求的后续重试由宿主置为 true，保证一次请求只占一个限速额度；
   * 书源脚本显式传入 skipRateLimit 时也走这里。
   */
  skipRateLimit?: boolean;
  /** 规则请求经登录检查重发时，外层传输已占用书源并发名额。 */
  sourceSlotHeld?: boolean;
}

export interface LegadoHttpResponse extends SourceResponseHeaders {
  url: string;
  status: number;
  text: string;
  /**
   * 请求失败原因。
   *
   * 书源常把 java.ajax 包在 try/catch 里做换线重试，所以网络失败不能
   * 直接终止整个脚本：缓存失败原因，重放时在调用点抛出普通异常，
   * 让书源自己的错误处理继续工作。
   */
  error?: string;
  /** 响应下发的 Set-Cookie，等价于 Legado CookieJar 收到的内容 */
  setCookie?: string[];
  /** 本次请求耗时（毫秒），对应 StrResponse.callTime()；脚本测速失败时可置为负错误码 */
  callTimeMs?: number;
}

/** 一次脚本执行期间跨轮次保留的书源状态 */
export interface LegadoSessionState {
  /** 书源变量，对应 source.getVariable / setVariable */
  variables: Record<string, unknown>;
  /** 登录表单内容，对应 source.getLoginInfo / putLoginInfo */
  loginInfo: Record<string, string>;
  /** 按主机名保存的 Cookie 串，等价于 Legado 的 CookieJar */
  cookies: Record<string, string>;
  /**
   * 会话变量表，按前缀分桶：
   * - 裸键：来源层（source.put / source.get 与无层级上下文的 java.put）
   * - `ruleData.<key>`：规则求值上下文的 ruleData 层（规则 @put 与规则脚本 java.put）
   * - `book.<bucket>.<key>`：书籍分桶变量
   * - `cacheMemory.*` / `cacheEntry.*` / `loginHeader.*` / `source.put.*`（旧版兼容读取）
   */
  locals: Record<string, unknown>;
  /** 发现页筛选参数 InfoMap（脚本 infoMap / saveKeys 持久化） */
  infoMap: Record<string, string>;
  /** java.androidId 返回值，与 Legado 一样取真实的 ANDROID_ID */
  deviceId: string;
}

/** RSS 文章上下文，对应 Legado 的 RssArticle（字段 + 文章级变量） */
export interface LegadoRssArticleState {
  origin: string;
  sort: string;
  title: string;
  order: string;
  link: string;
  pubDate: string;
  description: string;
  content: string;
  image: string;
  group: string;
  read: boolean;
  type: string;
  durPos: string;
  /** 文章级变量，对应 Legado 的 RuleDataInterface 变量表（列表规则写入、正文规则读取） */
  variables: Record<string, unknown>;
}

/** 同一条规则的各脚本阶段共用，java.setContent 可更新后续阶段的取值范围。 */
export interface LegadoRuleContent {
  src: string;
  /** 文本无法保留 HTML 条目自身的属性作用域和 JS 对象的原键访问语义。 */
  item?: Exclude<RuleItem, { kind: 'regex' }>;
  baseUrl?: string;
}

export interface LegadoScriptValues {
  /** 上一步结果，对应脚本里的 result */
  result?: unknown;
  /** 当前地址，对应 baseUrl */
  baseUrl?: string;
  /** 搜索关键字，对应 key */
  key?: string;
  /** RSS 搜索规则数据里的关键字，对应 Legado 的 searchKey 变量 */
  searchKey?: string;
  /** JS 源 explore 函数的入口地址，对应 url（Legado JsSourceEngine 的绑定） */
  url?: string;
  /** 页码，对应 page；脚本全局注入时按整数处理（Legado evalJS 的 toIntOrNull） */
  page?: number;
  /** 批量正文规则上下文里的章节列表，对应 chapters（Legado batchContext.chapters） */
  chapters?: unknown[];
  /** 段评段落序号，对应 paraIndex（Legado localBindings.paraIndex） */
  paraIndex?: unknown;
  /** 段评段落数据，对应 paraData（Legado localBindings.paraData） */
  paraData?: unknown;
  /** 段评回复 ID，对应 reviewId（JS 源 getReviewReplies 的局部绑定） */
  reviewId?: string;
  /** 书籍信息，对应 book */
  book?: Record<string, unknown>;
  /** 章节信息，对应 chapter */
  chapter?: Record<string, unknown>;
  /** 当前章节标题，对应 title（Legado 与 chapter.title 相同） */
  title?: string;
  /** 当前规则内容原文，对应 src */
  src?: string;
  /** 规则内部共享的内容，独立于本次脚本可见的 src 快照。 */
  ruleContent?: LegadoRuleContent;
  /** 当前章节的下一章地址，对应 nextChapterUrl */
  nextChapterUrl?: string;
  /** 当前处于 preUpdateJs 上下文（java.reGetBook / java.refreshTocUrl 只能在此调用） */
  preUpdateJs?: boolean;
  /** 当前处于详情页刷新/目录来自详情页的脚本上下文，对应 fromBookInfo */
  fromBookInfo?: boolean;
  /** 目录格式化脚本的章节序号（从 1 开始），对应 formatJs 的 index */
  index?: number;
  /** 目录格式化脚本的全局整数变量，对应 formatJs 的 gInt */
  gInt?: number;
  /** 登录界面取值或发现页 InfoMap，对应脚本里的 infoMap */
  infoMap?: Record<string, string>;
  /** 登录按钮是否为长按触发，对应 Legado SourceLoginDialog 的 isLongClick */
  isLongClick?: boolean;
  /** 书源事件回调的事件名（ruleContent.callBackJs），对应 event */
  event?: string;
  /** 登录 UI v2 渲染状态原文，对应 __loginState */
  __loginState?: string;
  /** 登录 UI v2 动作名，对应 __loginAction */
  __loginAction?: string;
  /** 登录 UI v2 动作表单 JSON，对应 __loginForm */
  __loginForm?: string;
  /** RSS 文章上下文，对应脚本里的 rssArticle；书源脚本不传 */
  rssArticle?: LegadoRssArticleState;
  /**
   * 当前脚本由规则引擎执行（字段 / 列表 / 正文规则里的 @js、模板与 @webjs）。
   *
   * 缺口 65：java.put / java.get 与规则 @put / @get 共用 chapter → book → ruleData → source
   * 变量层级；只有规则求值上下文才启用 ruleData 层，直接执行的来源脚本（登录等）
   * 写回来源层，对齐 Legado BaseSource.evalJs 中 java === source 的绑定。
   */
  ruleContext?: boolean;
}

export interface LegadoScriptInput {
  /** jsLib，书源声明的公共函数库 */
  lib: string;
  /** 本次要执行的规则或函数调用 */
  code: string;
  values: LegadoScriptValues;
  /** 书源名称，对应 source.bookSourceName */
  sourceName: string;
  /** MD3 首页模块只在本次请求中覆盖 source.getVariable()。 */
  temporaryVariable?: string;
  /** 书源标识，对应 source.getKey */
  sourceUrl: string;
  /** 书源类型 bookSourceType，对应 source.bookSourceType / getBookType */
  bookSourceType?: number;
  /** 登录界面定义原文，对应 source.loginUi */
  loginUi: string;
  /** 登录脚本原文（loginUrl），对应 source.login()；RSS 等无登录脚本的调用方不传 */
  loginUrl?: string;
  /** 书源配置里的固定请求头，后台 WebView 与书源脚本请求头共用 */
  sourceHeaders?: Record<string, string>;
}

export type LegadoHttpSender = (
  request: LegadoHttpRequest,
  options?: { signal?: AbortSignal },
) => Promise<LegadoHttpResponse>;

/** java.showBrowser 的页面初始化脚本与底部网页配置。 */
export interface LegadoBrowserPageOptions {
  preloadJs?: string;
  config?: string;
}

/** 书源要求打开的网页（java.startBrowserAwait / java.startBrowser） */
export interface LegadoBrowserRequest {
  url: string;
  title: string;
  /** startBrowser 或 startBrowserAwait 传入的初始 HTML，直接载入页面 */
  html?: string;
  /**
   * startBrowserAwait 是否在用户完成网页后重新请求原地址，默认 true。
   *
   * 对齐 Legado：重新请求能拿到验证通过后的服务端响应，书源要读取页面里
   * 用户改过的表单值时传 false，直接使用 WebView 返回的 HTML。
   */
  refetchAfterSuccess?: boolean;
}

/** 网页弹层返回的结果 */
export interface LegadoBrowserResult {
  /** 页面最终 HTML */
  html: string;
  /** 页面最终地址 */
  url?: string;
  /** 页面 Cookie，用于写回 CookieJar 与后续重新请求 */
  cookie?: string;
}

export type LegadoBrowserHandler = (
  request: LegadoBrowserRequest,
) => Promise<string | LegadoBrowserResult>;

/** chapter.update() 透出的章节快照，对应 Legado BookChapter 持久化字段 */
export interface LegadoChapterUpdate {
  url: string;
  title: string;
  /** 章节图标地址；未设置时为 null */
  imgUrl: string | null;
  /** 音频章节歌词；未设置时为 null */
  lyric: string | null;
  /** 视频章节弹幕；未设置时为 null */
  danmaku: string | null;
  /** 章节变量表 JSON；变量表为空时为 null */
  variables: string | null;
}

/** 书源脚本请求宿主执行的动作，对应 Legado 的 JavascriptInterface 副作用 */
export type LegadoJsAction =
  | { type: 'refreshTocUrl' }
  | { type: 'reGetBook' }
  | { type: 'refreshExplore' }
  | { type: 'reLoginView' }
  | { type: 'searchBook'; key: string; searchScope: string }
  | { type: 'refreshBookInfo' }
  | { type: 'refreshBookToc' }
  | { type: 'refreshContent' }
  | { type: 'openVideoPlayer'; url: string; title: string; isFloat: boolean }
  | { type: 'updateChapter'; chapter: LegadoChapterUpdate };

/** 重放时按章节暂存写入操作，脚本仍同步得到校验结果。 */
export type StageChapterWrite = (index: number, write: () => void) => void;

/** 登录检查持有本次规则地址和解析后的请求，重定向后的响应地址只属于 result。 */
export interface LegadoLoginRequest {
  ruleUrl: string;
  /** 动态地址在 initUrl 调用点按当前会话重新解析。 */
  initUrl?: (state: LegadoSessionState) => Promise<LegadoLoginRequest>;
  getStrResponse: (
    state: LegadoSessionState,
    send: LegadoHttpSender,
    webViewJs?: string,
    sourceRegex?: string,
    useWebView?: boolean,
  ) => Promise<LegadoHttpResponse>;
}

export interface LegadoScriptOptions {
  chapterTheme?: ChapterTheme;
  input: LegadoScriptInput;
  state: LegadoSessionState;
  /**
   * 执行期间最新已知的会话状态引用。
   *
   * 重放引擎按轮次克隆状态，异常抛出时没有 result 可供取回；宿主通过这个
   * 可写引用拿到失败前已产生的 Cookie 与会话变量（典型：登录成功后解析抛错）。
   * 引擎只写入 current，不读回；不传时行为完全不变。
   */
  stateSink?: { current: LegadoSessionState | null };
  send: LegadoHttpSender;
  /** 仅在规则请求的 loginCheckJs 中绑定。 */
  loginRequest?: LegadoLoginRequest;
  /**
   * 打开网页并返回用户完成后的 HTML。
   *
   * 对应 java.startBrowserAwait：书源设置页要在页面里改完再点确认，
   * 脚本随后解析返回的 HTML 取值，所以这里必须等待用户操作完成。
   */
  openBrowser?: LegadoBrowserHandler;
  /** 打开网页浏览（不等待结果），对应 java.startBrowser */
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  /** 书源脚本触发宿主动作（java.refreshExplore / searchBook / reLoginView / refreshTocUrl / reGetBook / refreshBookInfo / refreshBookToc / refreshContent / openVideoPlayer / chapter.update） */
  onSourceAction?: (action: LegadoJsAction) => void;
  /** source.putConcurrent(value)：书源脚本运行时修改并发限速 */
  onPutConcurrent?: (value: string) => void;
  /**
   * 批量正文规则里 java.cacheContent(chapter, content) 的回传。
   * 未提供时调用 java.cacheContent 会抛错（对齐 Legado：只能在 contentBatch 中调用）；
   * 返回 false 表示正文被丢弃，脚本可据此判断；缺省按 true 处理。
   */
  onCacheContent?: (chapter: unknown, content: string, stage?: StageChapterWrite) => boolean | void;
  /** 后台 WebView 执行器，未传时使用应用注册的全局执行器 */
  runWebView?: (request: SourceWebViewRequest) => Promise<SourceWebViewResult>;
  /** 图片验证码输入，对应 java.getVerificationCode */
  requestVerificationCode?: (imageUrl: string) => Promise<string>;
  /** 外部取消信号：批量测源停止时取消等待中的网页、验证码与后续重放 */
  signal?: AbortSignal;
  /**
   * 规则脚本执行超时时间（毫秒），默认 120000（与参考实现 READER_JS_TIMEOUT 默认值一致）。
   *
   * Hermes/RN 没有 vm timeout，纯同步死循环无法抢占中断；超时只在宿主回调边界、
   * 待执行请求/WebView 挂起前后与重放轮次之间检查。
   */
  timeoutMs?: number;
  onLog?: (message: string) => void;
  onToast?: (message: string) => void;
  /**
   * 引擎侧告警：会话变量超限、写入被丢弃等不该静默的问题。
   * 与 onLog 区分开，便于宿主统一写入运行日志。
   */
  onWarning?: (message: string) => void;
  /**
   * 是否启用书源的 CookieJar。
   *
   * Legado 默认开启：响应里的 Set-Cookie 会被保存，后续请求自动带上；
   * 书源脚本手写的 Cookie 也会与 CookieJar 合并。关掉后只使用脚本
   * 显式传入的 Cookie。
   */
  enabledCookieJar?: boolean;
  /** 单次执行的网络补齐轮数上限，防止脚本因重放不收敛而死循环 */
  maxRounds?: number;
  /**
   * 单次 run 内脚本随机数与时间的确定性（缺口 62），默认开启。
   *
   * 开启时按调用序号跨重放轮次复用 Math.random / java.randomUUID /
   * crypto.getRandomValues / CryptoJS WordArray.random 的结果，并把脚本可见的
   * Date.now() 与 new Date() 冻结在 run 起点时间，使 nonce/签名类脚本可收敛重放。
   * 宿主自身的超时、Cookie 过期、缓存 deadline 与网络耗时仍使用真实时钟。
   * 传 false 关闭，恢复到每次调用真实随机与真实时间。
   */
  deterministic?: boolean;
}

export interface LegadoScriptResult {
  /** 脚本的完成值：通常是字符串、数组或 JSON 字符串 */
  value: unknown;
  /** 执行结束后的状态，调用方据此持久化变量、登录信息与 Cookie */
  state: LegadoSessionState;
  /** 传入 rssArticle 时，脚本结束后（最终重放轮次）的文章上下文 */
  rssArticle?: LegadoRssArticleState;
  /** 脚本执行结束时全局 gInt 的终值（formatJs 等跨次执行需要） */
  gInt?: number;
  /** 实际执行的轮数，用于调试 */
  rounds: number;
}

/** 书源脚本要求的宿主能力，后续接入 QuickJS 时由原生侧实现同一组接口 */
export interface LegadoScriptEngine {
  readonly kind: 'replay' | 'quickjs';
  run(options: LegadoScriptOptions): Promise<LegadoScriptResult>;
}
