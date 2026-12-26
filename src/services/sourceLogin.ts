import type {
  LegadoBrowserHandler,
  LegadoBrowserPageOptions,
  LegadoSessionState,
} from '@/engine/legado-js/types';
import { scriptValueToText } from '@/engine/rule/script';
import { isJsSource, resolveSourceLoginScript } from '@/engine/source/legadoConfig';
import {
  extractLoginUiJs,
  isLoginUiV2,
  parseLoginUiV2ActionResult,
  parseLoginUiV2Render,
  resolveLoginUiV2FieldValue,
  type LoginUiV2ActionResult,
  type LoginUiV2Row,
} from '@/engine/source/loginUiV2';
import { AppError, getErrorMessage } from '@/utils/errors';

import { loadJsSourceMeta } from './jsSource';
import { loadSourceRuntime, runSourceScript, type SourceRuntime } from './sourceScript';
import {
  resetSourceSession,
  updateSourceSession,
  saveSourceSession,
  type SourceSessionKey,
} from './sourceSession';
import { createRssRuntime } from './rssRuntime';
import { loadRssSources } from './rssSources';

/**
 * 书源登录。
 *
 * 对齐 Legado 的约定：
 * - loginUi 描述登录界面，输入项按名称收集成 source.getLoginInfo()；
 * - loginUrl 或 jsLib 里的 login() 负责发起请求并写入 Cookie。
 */

export type LoginFieldType = 'text' | 'secret' | 'button' | 'select' | 'label';

/** loginUi 字段的用途：登录凭据还是书源设置项 */
export type LoginFieldScope = 'login' | 'setting';

export interface LoginUiField {
  name: string;
  type: LoginFieldType;
  /** 按钮点击时执行的脚本 */
  action: string | null;
  /** 下拉项的可选值 */
  options: string[];
  /** 书源声明的默认值 */
  defaultValue: string;
  /** 用途，决定它出现在登录表单还是书源设置里 */
  scope: LoginFieldScope;
  /** 显示标签；登录 UI v2 的 name 是标签，key 才是字段名 */
  label?: string;
  /** 输入提示（v2 hint） */
  hint?: string;
  /** 倒计时秒数（v2 countdown，UI 行为先保留） */
  countdown?: number | null;
}

function toDefaultText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return '';
}

/**
 * 区分登录凭据与书源设置。
 *
 * Legado 的 loginUi 既放账号密码，也放筛选来源这类设置项：
 * 带 action 或 select 的字段属于设置，纯输入且没有 action 的才是登录表单。
 */
export function isLoginInputField(field: LoginUiField): boolean {
  return field.type !== 'button' && field.type !== 'label' && field.scope === 'login';
}

export function isLoginSettingField(field: LoginUiField): boolean {
  return field.type !== 'button' && field.type !== 'label' && field.scope === 'setting';
}

/** loginUi 声明的默认值，界面在尚未保存过设置时用它回显 */
export function defaultLoginValues(fields: LoginUiField[]): Record<string, string> {
  const result: Record<string, string> = {};

  fields.forEach((field) => {
    if (field.type === 'label') {
      return;
    }

    result[field.name] = field.defaultValue;
  });

  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readOptions(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) =>
      typeof item === 'string' ? item : isRecord(item) ? String(item.name ?? '') : '',
    )
    .filter((item) => item.length > 0);
}

/**
 * 解析 loginUi。
 *
 * Legado 用 text 表示普通输入、button 表示按钮、select 表示下拉，
 * 其余类型（密码等）按输入框处理，界面上隐藏输入内容。
 */
export function parseLoginUi(raw: string): LoginUiField[] {
  if (!raw.trim()) {
    return [];
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!Array.isArray(parsed)) {
    return [];
  }

  const fields: LoginUiField[] = [];

  parsed.forEach((item, index) => {
    if (!isRecord(item)) {
      return;
    }

    const name = typeof item.name === 'string' ? item.name.trim() : '';

    if (!name) {
      return;
    }

    const rawType = typeof item.type === 'string' ? item.type : '';
    const action =
      typeof item.action === 'string' && item.action.trim() ? item.action.trim() : null;
    const defaultValue = toDefaultText(item.default);

    if (rawType === 'label') {
      fields.push({
        name: `__label__${index}`,
        label: name,
        type: 'label',
        action: null,
        options: [],
        defaultValue,
        scope: 'login',
      });
      return;
    }

    if (rawType === 'button') {
      fields.push({ name, type: 'button', action, options: [], defaultValue, scope: 'setting' });
      return;
    }

    if (rawType === 'select') {
      fields.push({
        name,
        type: 'select',
        action,
        options: readOptions(item.chars),
        defaultValue,
        scope: 'setting',
      });
      return;
    }

    fields.push({
      name,
      type: rawType === 'text' || rawType === '' ? 'text' : 'secret',
      action,
      options: [],
      defaultValue,
      // 带 action 的文本项由按钮或失焦提交，属于设置；纯文本先按登录凭据处理，
      // 随后用 login() 实际读取的字段名再校准一次。
      scope: action ? 'setting' : 'login',
    });
  });

  return fields;
}

/** 找出函数体，用于判断登录脚本真正读取了哪些字段 */
function findFunctionBody(source: string, name: string): string {
  const pattern = new RegExp(`\\bfunction\\s+${name}\\s*\\([^)]*\\)\\s*\\{`);
  const match = pattern.exec(source);

  if (!match) {
    return '';
  }

  const start = match.index + match[0].length;
  let depth = 1;
  let index = start;
  let state: 'code' | 'single' | 'double' | 'template' | 'line' | 'block' = 'code';

  while (index < source.length) {
    const char = source[index] ?? '';
    const next = source[index + 1] ?? '';

    if (state === 'code') {
      if (char === "'") {
        state = 'single';
      } else if (char === '"') {
        state = 'double';
      } else if (char === '`') {
        state = 'template';
      } else if (char === '/' && next === '/') {
        state = 'line';
        index += 2;
        continue;
      } else if (char === '/' && next === '*') {
        state = 'block';
        index += 2;
        continue;
      } else if (char === '{') {
        depth += 1;
      } else if (char === '}') {
        depth -= 1;

        if (depth === 0) {
          return source.slice(start, index);
        }
      }

      index += 1;
      continue;
    }

    if (state === 'line') {
      if (char === '\n') {
        state = 'code';
      }

      index += 1;
      continue;
    }

    if (state === 'block') {
      if (char === '*' && next === '/') {
        state = 'code';
        index += 2;
        continue;
      }

      index += 1;
      continue;
    }

    if (char === '\\') {
      index += 2;
      continue;
    }

    if (
      (state === 'single' && char === "'") ||
      (state === 'double' && char === '"') ||
      (state === 'template' && char === '`')
    ) {
      state = 'code';
    }

    index += 1;
  }

  return source.slice(start);
}

/** 提取脚本里读取的 result 字段名：result.邮箱 / result['邮箱'] 两种写法 */
function extractResultKeys(code: string): Set<string> {
  const keys = new Set<string>();

  if (!code) {
    return keys;
  }

  const dotted = /result\s*\.\s*([\p{L}\p{N}_$]+)/gu;
  let match = dotted.exec(code);

  while (match) {
    if (match[1]) {
      keys.add(match[1]);
    }

    match = dotted.exec(code);
  }

  const bracketed = /result\s*\[\s*['"]([^'"]+)['"]\s*\]/g;
  match = bracketed.exec(code);

  while (match) {
    if (match[1]) {
      keys.add(match[1]);
    }

    match = bracketed.exec(code);
  }

  return keys;
}

/**
 * 用 login() 实际读取的字段校准 loginUi。
 *
 * 登录脚本里读取的 result 字段才是账号密码；其余纯文本项（例如"发现页来源"）
 * 由设置按钮写回源变量，归到书源设置区。
 * 老书源若用 source.getLoginInfo() 整体取值，脚本里读不到具体字段，
 * 这时保留全部文本项为登录凭据，避免登录表单变空。
 */
function refineFieldScopes(
  fields: LoginUiField[],
  loginUrl: string,
  jsLib: string,
): LoginUiField[] {
  const credentialNames = extractResultKeys(findFunctionBody(`${loginUrl}\n${jsLib}`, 'login'));

  if (credentialNames.size === 0) {
    return fields;
  }

  return fields.map((field) => {
    if (field.type === 'button' || field.type === 'select' || field.type === 'label') {
      return field;
    }

    const scope: LoginFieldScope = credentialNames.has(field.name) ? 'login' : 'setting';

    return scope === field.scope ? field : { ...field, scope };
  });
}

/**
 * loginUi 的按钮动作定义在 loginUrl 里，执行前要把这段脚本一起加载，
 * 否则 register() / logout() 这类函数在全局根本不存在。
 */
function buildActionCode(loginUrl: string, action: string): string {
  const source = loginUrl.trim();

  if (!source || /^https?:\/\//i.test(source) || !/function|=>/.test(source)) {
    return action;
  }

  return `${source}\n;${action}`;
}

function findLoginFunction(code: string): boolean {
  return /\bfunction\s+login\s*\(/.test(code);
}

/**
 * 组装登录脚本：先把 loginUrl 里的函数定义跑一遍，再调用 login(true)。
 * loginUrl 为空时回退到 jsLib 中已有的 login 函数。
 */
function buildLoginCode(loginUrl: string, jsLib: string): string {
  const source = loginUrl.trim();
  const looksLikeUrl = /^https?:\/\//i.test(source);

  if (looksLikeUrl) {
    throw new AppError(
      'VALIDATION_FAILED',
      '该书源使用网页登录，当前版本请在系统浏览器完成登录后再回到应用',
    );
  }

  const hasLogin = findLoginFunction(source) || findLoginFunction(jsLib);

  if (!hasLogin) {
    throw new AppError('VALIDATION_FAILED', '书源没有提供登录脚本');
  }

  if (source.startsWith('//') || source.startsWith('/*')) {
    return `${source}\n;login(true);`;
  }

  if (source.includes('function') || source.includes('=>')) {
    return `${source}\n;login(true);`;
  }

  return 'login(true);';
}

function buildLogoutCode(loginUrl: string, jsLib: string): string | null {
  const source = loginUrl.trim();
  const hasLogout =
    /\bfunction\s+logout\s*\(/.test(source) || /\bfunction\s+logout\s*\(/.test(jsLib);

  if (!hasLogout) {
    return null;
  }

  if (source.includes('function')) {
    return `${source}\n;logout();`;
  }

  return 'logout();';
}

/** 登录 UI v2 的渲染状态：rows 为校验后的 RowUi，stateJson 交给动作与再次渲染 */
export interface SourceLoginV2State {
  rows: LoginUiV2Row[];
  stateJson: string;
}

async function loadLoginRuntime(key: SourceSessionKey): Promise<SourceRuntime> {
  if (typeof key === 'string') return loadSourceRuntime(key);
  const source = (await loadRssSources()).find((item) => item.id === key.rssId);
  if (!source) throw new AppError('VALIDATION_FAILED', '订阅源不存在或已被删除');
  return createRssRuntime(source);
}

export interface SourceLoginStatus {
  sourceName: string;
  /** 是否有可渲染的登录界面或可执行的登录操作（表单、v2 UI、登录脚本或已登录态） */
  hasLoginUi: boolean;
  /** 书源是否声明了登录入口（loginUrl 非空、声明登录表单或存在 login() 脚本） */
  hasLoginEntry: boolean;
  /** 书源声明的网页登录地址（loginUrl 为 http(s) 链接时） */
  webLoginUrl: string | null;
  /** 书源是否提供了可执行的登录脚本 */
  hasLoginScript: boolean;
  fields: LoginUiField[];
  loginInfo: Record<string, string>;
  loggedIn: boolean;
  /** 登录态判断依据，供界面展示 */
  hint: string;
  /** 登录 UI v2 渲染结果；非 v2 书源为 null */
  loginUiV2: SourceLoginV2State | null;
  /** 登录界面解析或 v2 渲染失败时的提示 */
  loginUiError: string | null;
}

/** 网页登录与缺少 login() 的书源都无法在应用内执行登录 */
function canRunLoginScript(loginUrl: string, jsLib: string): boolean {
  const source = loginUrl.trim();

  if (/^https?:\/\//i.test(source)) {
    return false;
  }

  return findLoginFunction(source) || findLoginFunction(jsLib);
}

/**
 * 缺口 94：对齐 BaseSource.hasLoginForm —— loginUi 去空白后非空且不是空数组 "[]"。
 * 与解释器 source.hasLoginForm() 同一口径。
 */
export function sourceHasLoginForm(loginUi: string | null | undefined): boolean {
  const form = (loginUi ?? '').trim();
  return form.length > 0 && form.replace(/\s+/g, '') !== '[]';
}

/**
 * 缺口 94：对齐 BaseSource.hasLogin —— 书源 loginUrl 非空，或声明了登录表单。
 *
 * 参数约定：
 *  - sourceLoginUrl：书源自身的 loginUrl 字段（纯 JS 源没有这个字段，不要传 mainJs）；
 *  - loginUi：解析后的登录界面定义文本；
 *  - loginScript / jsLib：登录脚本与公共脚本，用于保留旧判定兼容
 *    （loginUrl 或 jsLib 里存在 login() 函数也算有登录入口，避免已有登录入口的书源被误判为「未登录」）。
 */
export function sourceHasLogin(
  sourceLoginUrl: string | null | undefined,
  loginUi: string | null | undefined,
  loginScript = '',
  jsLib = '',
): boolean {
  if ((sourceLoginUrl ?? '').trim().length > 0) {
    return true;
  }

  if (sourceHasLoginForm(loginUi)) {
    return true;
  }

  return canRunLoginScript(loginScript, jsLib);
}

function hasCookie(state: LegadoSessionState): boolean {
  return Object.values(state.cookies).some((value) => value.trim().length > 0);
}

function isHttpUrl(text: string): boolean {
  return /^https?:\/\//i.test(text.trim());
}

function parseObjectText(text: string | null | undefined): Record<string, unknown> {
  const raw = text?.trim() ?? '';

  if (!raw) {
    return {};
  }

  try {
    const parsed: unknown = JSON.parse(raw);

    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function toStringRecord(value: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};

  Object.entries(value).forEach(([key, item]) => {
    result[key] = toDefaultText(item);
  });

  return result;
}

/** 登录 UI v2 的 rows 映射为界面字段：name 用 key（参与表单），label 保留书源标签 */
export function loginUiV2RowsToFields(
  rows: LoginUiV2Row[],
  stored: Record<string, string> = {},
  sessionInput: Record<string, string> = {},
): LoginUiField[] {
  const fields: LoginUiField[] = [];

  rows.forEach((row, index) => {
    if (row.type === 'label') {
      fields.push({
        name: `__label__${index}`,
        label: row.name,
        type: 'label',
        action: null,
        options: [],
        defaultValue: '',
        scope: 'login',
      });
      return;
    }

    if (row.type === 'button') {
      fields.push({
        name: row.action ?? row.name,
        label: row.name,
        type: 'button',
        action: row.action,
        options: [],
        defaultValue: '',
        scope: 'setting',
        countdown: row.countdown ?? null,
      });
      return;
    }

    const key = row.key ?? row.name;
    const rendered = resolveLoginUiV2FieldValue(row.value, sessionInput[key], stored[key]);

    if (row.type === 'select') {
      const options =
        row.options ??
        row.chars?.filter((item): item is string => typeof item === 'string' && item.length > 0) ??
        [];
      fields.push({
        name: key,
        label: row.name,
        type: 'select',
        action: row.action,
        options,
        defaultValue: rendered ?? row.default ?? options[0] ?? '',
        scope: 'setting',
      });
      return;
    }

    if (row.type === 'toggle') {
      const current = rendered ?? row.default ?? 'false';
      fields.push({
        name: key,
        label: row.name,
        type: 'select',
        action: row.action,
        options: ['false', 'true'],
        defaultValue: current === 'true' ? 'true' : 'false',
        scope: 'setting',
      });
      return;
    }

    fields.push({
      name: key,
      label: row.name,
      type: row.type === 'password' ? 'secret' : 'text',
      action: row.action,
      options: [],
      defaultValue: rendered ?? row.default ?? '',
      scope: 'login',
      hint: row.hint ?? undefined,
    });
  });

  return fields;
}

/** 求出 loginUi 定义文本：<js>/@js: 先抽脚本执行，其余原样返回 */
async function evaluateLoginUiText(runtime: SourceRuntime, loginUiText: string): Promise<string> {
  const loginUiJs = extractLoginUiJs(loginUiText);

  if (loginUiJs === null) {
    return loginUiText;
  }

  const loginScript = resolveSourceLoginScript(runtime.config);

  if (isHttpUrl(loginScript)) {
    throw new AppError(
      'VALIDATION_FAILED',
      '该书源使用网页登录，当前版本请在系统浏览器完成登录后再回到应用',
    );
  }

  const result = await runSourceScript(runtime, `${loginScript}\n;${loginUiJs}`, {
    values: {
      result: runtime.state.loginInfo,
      infoMap: runtime.state.loginInfo,
      book: undefined,
      chapter: undefined,
    },
    persist: false,
  });

  return scriptValueToText(result.value).trim();
}

function requireLoginUiV2Script(runtime: SourceRuntime): string {
  const loginScript = resolveSourceLoginScript(runtime.config).trim();

  if (!loginScript) {
    throw new AppError('VALIDATION_FAILED', '登录UI v2 缺少 loginUi/loginAction 脚本');
  }

  if (isHttpUrl(loginScript)) {
    throw new AppError(
      'VALIDATION_FAILED',
      '该书源使用网页登录，当前版本请在系统浏览器完成登录后再回到应用',
    );
  }

  return loginScript;
}

/** 在已有运行时上求值 loginUi(state)，返回校验后的 rows */
async function renderLoginUiV2Rows(
  runtime: SourceRuntime,
  stateJson: string,
): Promise<LoginUiV2Row[] | null> {
  const loginScript = requireLoginUiV2Script(runtime);
  const code = `${loginScript}\n;(function(){ return loginUi(JSON.parse(String(__loginState))); })()`;
  const result = await runSourceScript(runtime, code, {
    values: {
      __loginState: stateJson,
      result: {},
      book: undefined,
      chapter: undefined,
    },
    persist: false,
  });

  return parseLoginUiV2Render(scriptValueToText(result.value));
}

export interface SourceLoginV2RenderResult {
  rows: LoginUiV2Row[];
  fields: LoginUiField[];
  stateJson: string;
  loginInfo: Record<string, string>;
}

/** 登录 UI v2：按 stateJson（默认空对象）渲染 rows 与界面字段 */
export async function renderSourceLoginV2(
  sourceId: SourceSessionKey,
  stateJson = '{}',
): Promise<SourceLoginV2RenderResult> {
  const runtime = await loadLoginRuntime(sourceId);
  const normalizedState = stateJson.trim() || '{}';
  const rows = await renderLoginUiV2Rows(runtime, normalizedState);

  if (!rows) {
    throw new AppError('RULE_UNSUPPORTED', '登录UI v2 渲染结果格式错误');
  }

  return {
    rows,
    fields: loginUiV2RowsToFields(rows, runtime.state.loginInfo),
    stateJson: normalizedState,
    loginInfo: runtime.state.loginInfo,
  };
}

export interface SourceLoginV2ActionInput {
  action: string;
  stateJson?: string;
  form?: Record<string, string>;
  onToast?: (message: string) => void;
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  openBrowser?: LegadoBrowserHandler;
}

export interface SourceLoginV2ActionResult {
  command: LoginUiV2ActionResult;
  /** 返回了 state 并成功重新渲染时为新 rows；未要求重渲染时为 null */
  rows: LoginUiV2Row[] | null;
  fields: LoginUiField[] | null;
  stateJson: string;
  /** 动作要求重渲染但渲染失败时的原因；未要求重渲染或渲染成功时为 null */
  renderError: string | null;
  loginInfo: Record<string, string>;
  state: LegadoSessionState;
  /** 动作执行后的登录状态（口径与 readSourceLoginStatus 一致） */
  loggedIn: boolean;
  hint: string;
  /** 动作执行期间书源给出的提示 */
  message: string;
}

/** 登录 UI v2：执行 loginAction(action,state,form) 并落库 login 命令 */
export async function submitSourceLoginV2Action(
  sourceId: SourceSessionKey,
  input: SourceLoginV2ActionInput,
): Promise<SourceLoginV2ActionResult> {
  const runtime = await loadLoginRuntime(sourceId);
  const loginScript = requireLoginUiV2Script(runtime);
  const stateJson = input.stateJson?.trim() || '{}';
  const form = input.form ?? {};
  const code = `${loginScript}\n;(function(){ return loginAction(String(__loginAction), JSON.parse(String(__loginState)), JSON.parse(String(__loginForm))); })()`;
  const messages: string[] = [];
  const result = await runSourceScript(runtime, code, {
    values: {
      __loginAction: input.action,
      __loginState: stateJson,
      __loginForm: JSON.stringify(form),
      result: {},
      book: undefined,
      chapter: undefined,
    },
    persist: false,
    onToast: (message) => {
      const trimmed = message.trim();

      if (trimmed) {
        messages.push(trimmed);
      }

      input.onToast?.(trimmed);
    },
    onLog: () => undefined,
    onOpenUrl: input.onOpenUrl,
    openBrowser: input.openBrowser,
  });
  const command = parseLoginUiV2ActionResult(scriptValueToText(result.value));

  if (command.malformed) {
    throw new AppError('RULE_UNSUPPORTED', '登录UI v2 动作返回了无效命令');
  }

  if (command.loginJson) {
    runtime.state.loginInfo = toStringRecord(parseObjectText(command.loginJson));
  }

  await saveSourceSession(sourceId, runtime.state);

  if (isJsSource(runtime.config)) {
    try {
      // JS 源写在 mainJs config 里的 loginCheckJs 需先投影到运行配置，与 readSourceLoginStatus 口径一致
      await loadJsSourceMeta(runtime);
    } catch {
      // 元数据投影失败时退化为 Cookie 判断
    }
  }

  const verdict = await resolveSessionLoginVerdict(runtime);

  const nextStateJson = command.stateJson ?? stateJson;
  let rows: LoginUiV2Row[] | null = null;
  let renderError: string | null = null;

  if (command.stateJson !== null) {
    try {
      rows = await renderLoginUiV2Rows(runtime, nextStateJson);
    } catch (error) {
      renderError = getErrorMessage(error);
      rows = null;
    }

    if (!rows && !renderError) {
      renderError = '登录UI v2 渲染结果格式错误';
    }
  }

  return {
    command,
    rows,
    fields: rows ? loginUiV2RowsToFields(rows, runtime.state.loginInfo, form) : null,
    stateJson: nextStateJson,
    renderError,
    loginInfo: runtime.state.loginInfo,
    state: runtime.state,
    loggedIn: verdict.loggedIn,
    hint: verdict.hint,
    message: messages[messages.length - 1] ?? '',
  };
}

/** 登录界面定义：JS 源以 mainJs 顶层 config.loginUi 为准，失败或为空时回落书源 loginUi 字段 */
async function resolveLoginUiText(runtime: SourceRuntime): Promise<string> {
  if (!isJsSource(runtime.config)) {
    return runtime.config.loginUi;
  }

  try {
    const meta = await loadJsSourceMeta(runtime);
    const metaUi = meta.config.loginUi.trim();

    if (metaUi) {
      return metaUi;
    }
  } catch {
    // mainJs 元数据执行失败时回落书源 loginUi 字段，不阻断登录页加载
  }

  return runtime.config.loginUi;
}

async function resolveSessionLoginVerdict(
  runtime: SourceRuntime,
): Promise<{ loggedIn: boolean; hint: string }> {
  let loggedIn = hasCookie(runtime.state);
  let hint = loggedIn ? '已保存登录凭证' : '尚未登录';

  const checkScript = runtime.config.loginCheckJs.trim();

  // RSS 的 loginCheckJs 处理 StrResponse，登录面板没有请求结果，不能凭空调用它。
  if (checkScript && !runtime.sessionKey) {
    try {
      const result = await runSourceScript(runtime, checkScript, { persist: false });
      const text = scriptValueToText(result.value).trim();
      const normalized = text.toLowerCase();
      const falsy =
        !text ||
        normalized === 'false' ||
        normalized === '0' ||
        normalized === 'null' ||
        normalized === 'undefined';

      if (falsy) {
        loggedIn = false;
        hint = '登录已失效';
      } else {
        loggedIn = true;
        hint = '登录状态正常';
      }
    } catch {
      // 检查脚本失败时保留 Cookie 判断结果
    }
  }

  return { loggedIn, hint };
}

export async function readSourceLoginStatus(
  sourceId: SourceSessionKey,
): Promise<SourceLoginStatus> {
  const runtime = await loadLoginRuntime(sourceId);
  const loginUrl = resolveSourceLoginScript(runtime.config);
  const loginUiText = await resolveLoginUiText(runtime);
  let fields: LoginUiField[] = [];
  let loginUiV2: SourceLoginV2State | null = null;
  let loginUiError: string | null = null;

  if (isLoginUiV2(loginUiText)) {
    try {
      const rows = await renderLoginUiV2Rows(runtime, '{}');

      if (rows) {
        fields = loginUiV2RowsToFields(rows, runtime.state.loginInfo);
        loginUiV2 = { rows, stateJson: '{}' };
      } else {
        loginUiError = '登录UI v2 渲染结果格式错误';
      }
    } catch (error) {
      loginUiError = getErrorMessage(error);
    }
  } else {
    try {
      const loginUiJson = await evaluateLoginUiText(runtime, loginUiText);

      fields = refineFieldScopes(parseLoginUi(loginUiJson), loginUrl, runtime.config.jsLib);
    } catch (error) {
      loginUiError = getErrorMessage(error);
    }
  }

  const { loggedIn, hint } = await resolveSessionLoginVerdict(runtime);

  const hasLoginScript = canRunLoginScript(loginUrl, runtime.config.jsLib);
  // 缺口 94：对齐 BaseSource.hasLogin（loginUrl 非空或声明的登录表单非空），保留登录入口声明判定
  const hasLoginEntry = sourceHasLogin(
    runtime.config.loginUrl,
    loginUiText,
    loginUrl,
    runtime.config.jsLib,
  );
  const webLoginUrl = isHttpUrl(runtime.config.loginUrl) ? runtime.config.loginUrl.trim() : null;

  return {
    sourceName: runtime.source.name,
    // hasLoginUi 只表示存在可渲染的登录界面或可执行的登录操作；
    // 声明了 loginUrl 但无法在应用内渲染或执行时，由登录页按 hasLoginEntry / webLoginUrl 展示说明卡。
    hasLoginUi: fields.length > 0 || loginUiV2 !== null || hasLoginScript || loggedIn,
    hasLoginEntry,
    webLoginUrl,
    hasLoginScript,
    fields,
    loginInfo: runtime.state.loginInfo,
    loggedIn,
    hint,
    loginUiV2,
    loginUiError,
  };
}

export interface SourceLoginInput {
  values: Record<string, string>;
  onToast?: (message: string) => void;
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  openBrowser?: LegadoBrowserHandler;
}

export interface SourceLoginResult {
  success: boolean;
  message: string;
  state: LegadoSessionState;
}

export async function loginSource(
  sourceId: SourceSessionKey,
  input: SourceLoginInput,
): Promise<SourceLoginResult> {
  const runtime = await loadLoginRuntime(sourceId);
  const messages: string[] = [];

  runtime.state.loginInfo = { ...runtime.state.loginInfo, ...input.values };

  const code = buildLoginCode(resolveSourceLoginScript(runtime.config), runtime.config.jsLib);

  try {
    const result = await runSourceScript(runtime, code, {
      // 书源的 login(true) 会直接读取脚本里的 result.邮箱 / result.密码，
      // 所以这里必须把登录表单内容作为 result 传进去。
      values: {
        result: runtime.state.loginInfo,
        infoMap: runtime.state.loginInfo,
        isLongClick: false,
      },
      onToast: (message) => {
        const trimmed = message.trim();

        if (trimmed) {
          messages.push(trimmed);
        }

        input.onToast?.(trimmed);
      },
      onLog: () => undefined,
      onOpenUrl: input.onOpenUrl,
      openBrowser: input.openBrowser,
    });

    const text = scriptValueToText(result.value).trim();
    const success = text === 'true' || text === '1';

    // 对齐 Legado：是否已登录以书源 login() 的返回值为准。书源发现已有凭证时
    // 会直接提示「请先退出登录」并返回 true，此时沿用书源结论，不覆盖旧凭证；
    // 脚本没有明确结论时才退回「Cookie 里存在凭证」这一判断。
    const loggedIn = success || hasCookie(result.state);

    await saveSourceSession(sourceId, result.state);

    return {
      success: loggedIn,
      message: messages[messages.length - 1] ?? (loggedIn ? '登录成功' : '登录失败'),
      state: result.state,
    };
  } catch (error) {
    // 登录失败不改动已保存的凭证，磁盘上仍是上一次可用的登录态。
    throw new AppError('RULE_UNSUPPORTED', `登录失败：${getErrorMessage(error)}`, error);
  }
}

export async function logoutSource(sourceId: SourceSessionKey): Promise<void> {
  const runtime = await loadLoginRuntime(sourceId);
  const messages: string[] = [];
  const code = buildLogoutCode(resolveSourceLoginScript(runtime.config), runtime.config.jsLib);

  if (!code) {
    if (typeof sourceId === 'string') {
      await resetSourceSession(sourceId);
    } else {
      // RSS 自定义变量也是用户在编辑器里保存的配置，退出登录时保留。
      await updateSourceSession(sourceId, (state) => ({
        ...state,
        cookies: {},
        locals: {},
        loginInfo: {},
        infoMap: {},
      }));
    }
    return;
  }

  await runSourceScript(runtime, code, {
    onToast: (message) => messages.push(message),
    persist: true,
  });
}

export interface SourceActionOptions {
  onToast?: (message: string) => void;
  onOpenUrl?: (
    url: string,
    title?: string,
    html?: string,
    options?: LegadoBrowserPageOptions,
  ) => void;
  openBrowser?: LegadoBrowserHandler;
  /** 界面上已填写但尚未保存的 loginUi 取值，按钮脚本通过 result 读取 */
  values?: Record<string, string>;
  /** 是否由长按触发，对应 Legado SourceLoginDialog 的 isLongClick；普通点击为 false */
  isLongClick?: boolean;
}

/** 执行 loginUi 中按钮声明的脚本，例如注册、查看账号信息 */
export async function runSourceAction(
  sourceId: SourceSessionKey,
  action: string,
  options: SourceActionOptions = {},
): Promise<string> {
  const runtime = await loadLoginRuntime(sourceId);
  const messages: string[] = [];
  const loginInfo = { ...runtime.state.loginInfo, ...options.values };

  runtime.state.loginInfo = loginInfo;

  const result = await runSourceScript(
    runtime,
    buildActionCode(resolveSourceLoginScript(runtime.config), action),
    {
      values: { result: loginInfo, infoMap: loginInfo, isLongClick: options.isLongClick === true },
      onToast: (message) => {
        const trimmed = message.trim();

        if (trimmed) {
          messages.push(trimmed);
        }

        options.onToast?.(trimmed);
      },
      onOpenUrl: options.onOpenUrl,
      openBrowser: options.openBrowser,
    },
  );

  const text = scriptValueToText(result.value).trim();

  // longToast 是覆盖式提示，最终只保留最后一条，避免把"查询中"之类的过程提示也带出来
  return messages[messages.length - 1] ?? text;
}

export interface SourceLoginFieldResult {
  /** 应用后的设置值 */
  value: string;
  /** action 输出的提示或结果文本，可能为空 */
  message: string;
  state: LegadoSessionState;
}

/**
 * 应用 loginUi 里的设置项。
 *
 * 这类字段不是登录凭据，而是书源自己的设置：
 * action 会读写书源变量（例如 show(infoMap['平台'],'发现页来源')），
 * 因此需要把最新取值作为 infoMap 注入脚本，执行后统一落库。
 */
export async function applySourceLoginField(
  sourceId: SourceSessionKey,
  field: LoginUiField,
  value: string,
  values: Record<string, string>,
  options: SourceActionOptions = {},
): Promise<SourceLoginFieldResult> {
  const runtime = await loadLoginRuntime(sourceId);
  const infoMap: Record<string, string> = { ...values, [field.name]: value };

  runtime.state.loginInfo = { ...runtime.state.loginInfo, ...infoMap };

  if (!field.action) {
    await saveSourceSession(sourceId, runtime.state);
    return { value, message: '', state: runtime.state };
  }

  const messages: string[] = [];

  try {
    const result = await runSourceScript(
      runtime,
      buildActionCode(resolveSourceLoginScript(runtime.config), field.action),
      {
        values: { result: infoMap, infoMap, isLongClick: false },
        onToast: (message) => {
          const trimmed = message.trim();

          if (trimmed) {
            messages.push(trimmed);
          }

          options.onToast?.(trimmed);
        },
        onLog: () => undefined,
        onOpenUrl: options.onOpenUrl,
        openBrowser: options.openBrowser,
      },
    );

    return {
      value,
      message: messages[messages.length - 1] || scriptValueToText(result.value).trim(),
      state: result.state,
    };
  } catch (error) {
    throw new AppError(
      'RULE_UNSUPPORTED',
      `设置「${field.name}」失败：${getErrorMessage(error)}`,
      error,
    );
  }
}
