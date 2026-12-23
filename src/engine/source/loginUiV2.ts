/**
 * 登录 UI v2 协议（对齐 LegadoTeam RowUi / LoginUiV2 / BaseSource.getLoginUiJs）。
 *
 * 协议约定：
 * - loginUi 为 `{"version":2}` 时启用 v2，界面由 loginUi(state) 动态返回 rows；
 * - 按钮/开关动作交给 loginAction(action, state, form)，返回值是 {state,error,login,close} 命令；
 * - 非 v2 的 loginUi 仍按 RowUi 数组静态解析（loginUi 写成 <js>/@js: 时先抽脚本求值）。
 */

export const LOGIN_UI_V2_MARKER = '{"version":2}';

export type LoginUiV2RowType = 'text' | 'password' | 'button' | 'label' | 'toggle' | 'select';

/** 对齐 RowUi 数据类字段；倒计时、动态显隐等 UI 行为先解析保留 */
export interface LoginUiV2Row {
  name: string;
  type: LoginUiV2RowType;
  action: string | null;
  chars: (string | null)[] | null;
  default: string | null;
  viewName: string | null;
  style: Record<string, unknown> | null;
  key: string | null;
  hint: string | null;
  value: string | null;
  options: string[] | null;
  countdown: number | null;
}

/** 对齐 LoginUiV2.parseActionResult 的动作命令 */
export interface LoginUiV2ActionResult {
  stateJson: string | null;
  error: Record<string, string> | null;
  loginJson: string | null;
  close: boolean;
  unknownKeys: string[];
  malformed: boolean;
}

const LOGIN_UI_V2_ROW_TYPES = new Set<LoginUiV2RowType>([
  'text',
  'password',
  'button',
  'label',
  'toggle',
  'select',
]);

const KNOWN_ACTION_KEYS = new Set(['state', 'error', 'login', 'close']);

const INLINE_JS_PATTERN = /^<js>([\s\S]*?)<\/js>$|^@js:([\s\S]*)$/i;

/** 对齐 BaseSource.getLoginUiJs：loginUi 整体写成 <js>/@js: 时抽出脚本内容 */
export function extractLoginUiJs(raw: string | null | undefined): string | null {
  const text = raw?.trim() ?? '';

  if (!text) {
    return null;
  }

  const match = INLINE_JS_PATTERN.exec(text);

  if (!match) {
    return null;
  }

  return (match[1] ?? match[2] ?? '').trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 对齐 LoginUiV2.isV2：仅当 loginUi 是 JSON 对象且 version === 2 时视为 v2 */
export function isLoginUiV2(raw: string | null | undefined): boolean {
  const text = raw?.trim() ?? '';

  if (!text.startsWith('{')) {
    return false;
  }

  try {
    const parsed: unknown = JSON.parse(text);

    return isRecord(parsed) && parsed.version === 2;
  } catch {
    return false;
  }
}

function readText(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return '';
}

function readNullableText(value: unknown): string | null {
  if (typeof value === 'string') {
    return value;
  }

  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }

  return null;
}

/** toggle 的值只承载开关语义：宽松归一为 'true'/'false'/null，避免单字段异常拖垮整表渲染 */
function normalizeToggleValue(value: unknown): string | null {
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (typeof value === 'number') {
    if (value === 1) {
      return 'true';
    }

    if (value === 0) {
      return 'false';
    }

    return null;
  }

  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();

    if (normalized === 'true' || normalized === '1') {
      return 'true';
    }

    if (normalized === 'false' || normalized === '0') {
      return 'false';
    }
  }

  return null;
}

function readChars(value: unknown): (string | null)[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  return value.map((item) => (item === null || item === undefined ? null : readText(item)));
}

function readOptions(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null;
  }

  const options = value
    .map((item) => (item === null || item === undefined ? '' : readText(item)))
    .filter((item) => item.length > 0);

  return options.length > 0 ? options : null;
}

function readCountdown(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }

  return null;
}

function parseRow(item: unknown): LoginUiV2Row | null {
  if (!isRecord(item)) {
    return null;
  }

  const rawType = readText(item.type).trim() || 'text';

  if (!LOGIN_UI_V2_ROW_TYPES.has(rawType as LoginUiV2RowType)) {
    return null;
  }

  const name = readText(item.name);
  const actionText = readText(item.action).trim();
  const keyText = readText(item.key).trim();
  const viewNameText = readText(item.viewName);
  const hintText = readText(item.hint);
  const rowType = rawType as LoginUiV2RowType;
  const isToggle = rowType === 'toggle';

  return {
    name,
    type: rowType,
    action: actionText ? actionText : null,
    chars: readChars(item.chars),
    default: isToggle ? normalizeToggleValue(item.default) : readNullableText(item.default),
    viewName: viewNameText ? viewNameText : null,
    style: isRecord(item.style) ? item.style : null,
    key: keyText ? keyText : null,
    hint: hintText ? hintText : null,
    value: isToggle ? normalizeToggleValue(item.value) : readNullableText(item.value),
    options: readOptions(item.options),
    countdown: readCountdown(item.countdown),
  };
}

function isValidRow(row: LoginUiV2Row): boolean {
  if (!row.name.trim()) {
    return false;
  }

  if (row.countdown !== null && row.countdown < 0) {
    return false;
  }

  switch (row.type) {
    case 'text':
    case 'password':
      return Boolean(row.key && row.key.trim());
    case 'label':
      return true;
    case 'select':
      return Boolean(row.key && row.key.trim()) && Boolean(row.options && row.options.length > 0);
    case 'toggle':
      return (
        Boolean(row.key && row.key.trim()) &&
        (row.value === null || row.value === 'true' || row.value === 'false') &&
        (row.action === null || row.action.trim().length > 0)
      );
    case 'button':
      return Boolean(row.action && row.action.trim());
    default:
      return false;
  }
}

/**
 * 解析并校验 v2 渲染结果（对齐 LoginUiV2.parseRender）。
 *
 * 要求 rows 为非空数组、每行合法、字段 key 与动作 action 各自唯一；
 * 任一条不满足返回 null，由调用方按渲染失败处理。
 */
export function parseLoginUiV2Render(json: string | null | undefined): LoginUiV2Row[] | null {
  if (!json || !json.trim()) {
    return null;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.rows)) {
    return null;
  }

  const rows: LoginUiV2Row[] = [];

  for (const item of parsed.rows) {
    const row = parseRow(item);

    if (!row || !isValidRow(row)) {
      return null;
    }

    rows.push(row);
  }

  if (rows.length === 0) {
    return null;
  }

  const keys = rows
    .filter(
      (row) =>
        row.type === 'text' ||
        row.type === 'password' ||
        row.type === 'select' ||
        row.type === 'toggle',
    )
    .map((row) => row.key)
    .filter((key): key is string => Boolean(key));

  const actions = rows
    .filter((row) => row.type === 'button' || row.type === 'toggle')
    .map((row) => row.action)
    .filter((action): action is string => Boolean(action));

  if (keys.length !== new Set(keys).size || actions.length !== new Set(actions).size) {
    return null;
  }

  return rows;
}

function isJsonObjectValue(value: unknown): value is Record<string, unknown> {
  return isRecord(value);
}

/**
 * 解析 v2 动作返回命令（对齐 LoginUiV2.parseActionResult）。
 *
 * 空串/空白返回默认命令；state/error/login 必须是对象，close 必须是布尔；
 * 结构不合法时 malformed = true。
 */
export function parseLoginUiV2ActionResult(json: string | null | undefined): LoginUiV2ActionResult {
  if (!json || !json.trim()) {
    return {
      stateJson: null,
      error: null,
      loginJson: null,
      close: false,
      unknownKeys: [],
      malformed: false,
    };
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    return {
      stateJson: null,
      error: null,
      loginJson: null,
      close: false,
      unknownKeys: [],
      malformed: true,
    };
  }

  if (!isRecord(parsed)) {
    return {
      stateJson: null,
      error: null,
      loginJson: null,
      close: false,
      unknownKeys: [],
      malformed: true,
    };
  }

  const state = parsed.state ?? undefined;
  const error = parsed.error ?? undefined;
  const login = parsed.login ?? undefined;
  const close = parsed.close ?? undefined;

  if (
    (state !== undefined && state !== null && !isJsonObjectValue(state)) ||
    (error !== undefined && error !== null && !isJsonObjectValue(error)) ||
    (login !== undefined && login !== null && !isJsonObjectValue(login)) ||
    (close !== undefined && close !== null && typeof close !== 'boolean')
  ) {
    return {
      stateJson: null,
      error: null,
      loginJson: null,
      close: false,
      unknownKeys: [],
      malformed: true,
    };
  }

  let errors: Record<string, string> | null = null;

  if (isJsonObjectValue(error)) {
    errors = {};

    Object.entries(error).forEach(([key, value]) => {
      if (value !== null && value !== undefined) {
        errors![key] = readText(value);
      }
    });
  }

  return {
    stateJson: isJsonObjectValue(state) ? JSON.stringify(state) : null,
    error: errors,
    loginJson: isJsonObjectValue(login) ? JSON.stringify(login) : null,
    close: close === true,
    unknownKeys: Object.keys(parsed).filter((key) => !KNOWN_ACTION_KEYS.has(key)),
    malformed: false,
  };
}

/** 对齐 LoginUiV2.resolveFieldValue：渲染值优先，其次本次输入，最后已保存值 */
export function resolveLoginUiV2FieldValue(
  renderValue: string | null | undefined,
  sessionInput: string | undefined,
  stored: string | undefined,
): string | null {
  if (renderValue !== null && renderValue !== undefined) {
    return renderValue;
  }

  if (sessionInput !== undefined && sessionInput !== null) {
    return sessionInput;
  }

  return stored === undefined || stored === null ? null : stored;
}

/**
 * 解析静态/规则形态 loginUi 的 RowUi 默认值表（过滤 button）。
 *
 * 对齐 BaseSource.getLoginInfoMap：只取 name → default，非数组或非法条目按空表处理。
 */
export function parseLoginUiRowDefaults(raw: string | null | undefined): Record<string, string> {
  const text = raw?.trim() ?? '';

  if (!text || !text.startsWith('[')) {
    return {};
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }

  if (!Array.isArray(parsed)) {
    return {};
  }

  const info: Record<string, string> = {};

  parsed.forEach((item) => {
    if (!isRecord(item)) {
      return;
    }

    const name = readText(item.name).trim();

    if (!name || readText(item.type).trim() === 'button') {
      return;
    }

    info[name] = readNullableText(item.default) ?? '';
  });

  return info;
}
