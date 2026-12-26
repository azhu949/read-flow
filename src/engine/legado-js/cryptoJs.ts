/**
 * 书源脚本全局 CryptoJS。
 *
 * Legado 在 SharedJsScope 里为所有脚本作用域注入 assets/scripts/cryptojs.min.js，
 * 书源普遍直接使用 CryptoJS.MD5 / AES / enc 等 API。这里把同一份压缩源码内嵌进
 * 运行时，首次需要时在隔离函数作用域中求值一次并缓存，不挂到宿主 globalThis。
 */

import { CRYPTO_JS_SOURCE } from './cryptoJsSource';

/** CryptoJS 对脚本暴露的对象：字段来自运行时求值，这里只约束注入所需的最小形状 */
export type CryptoJsModule = Record<string, unknown>;

interface WordArrayLike {
  words: number[];
  sigBytes: number;
}

interface WordArrayStatic {
  create: (words: number[], sigBytes?: number) => WordArrayLike;
  random?: (nBytes: number) => WordArrayLike;
}

interface MutableCryptoJs extends Record<string, unknown> {
  lib?: {
    WordArray?: WordArrayStatic;
  };
}

interface HostCryptoLike {
  getRandomValues?: (buffer: Uint32Array) => Uint32Array;
}

interface CryptoJsShimModule {
  exports: unknown;
}

const CRYPTO_JS_GLOBAL_NAME = 'CryptoJS';
const RANDOM_WORD_RANGE = 0x100000000;

/** 宿主原生 eval：脚本窗口内全局 eval 被循环检查包装替换后，CryptoJS 初始化仍直接求值内嵌源码 */
const cryptoJsHostEval: ((source: string) => unknown) | null =
  typeof eval === 'function' ? (eval as (source: string) => unknown) : null;

let initialized = false;
let warningReported = false;
let initializationError: string | null = null;
let cachedCryptoJs: CryptoJsModule | null = null;
let cryptoJsBaseline: CryptoJsNodeSnapshot[] | null = null;
let hostCryptoRandomSource: HostCryptoLike | null | undefined;
/**
 * 解释器在脚本执行窗口内注入的确定性随机字来源（缺口 62）。
 *
 * WordArray.random 调用时按需读取它：同一调用序号跨重放轮次返回同一个随机字。
 * 为 null 时沿用宿主安全随机源或 Math.random。
 */
let deterministicRandomWordSource: (() => number) | null = null;

/** 设置/清除 WordArray.random 的确定性随机字来源；传 null 恢复真实随机源 */
export function setCryptoJsRandomWordSource(source: (() => number) | null): void {
  deterministicRandomWordSource = source;
}
/** 基线对象图中的全部节点，用于判断脚本保存的全局别名是否引用了 CryptoJS */
let cryptoJsGraphNodes = new WeakSet<object>();

interface CryptoJsNodeSnapshot {
  node: object;
  descriptors: Map<PropertyKey, PropertyDescriptor>;
}

const CRYPTO_JS_GRAPH_LIMIT = 5000;

function descriptorsEqual(first: PropertyDescriptor, second: PropertyDescriptor): boolean {
  return (
    first.configurable === second.configurable &&
    first.enumerable === second.enumerable &&
    first.writable === second.writable &&
    Object.is(first.value, second.value) &&
    first.get === second.get &&
    first.set === second.set
  );
}

/** 宿主内建对象与原型：遍历 CryptoJS 对象图时必须止步，不能纳入恢复范围 */
function collectHostProtectedObjects(): Set<object> {
  const protectedObjects = new Set<object>();
  const globals = globalThis as unknown as Record<string, unknown>;
  const add = (value: unknown): void => {
    if ((typeof value === 'object' && value !== null) || typeof value === 'function') {
      protectedObjects.add(value as object);
    }
  };

  add(globalThis);
  [
    'Object',
    'Function',
    'Array',
    'String',
    'Number',
    'Boolean',
    'Symbol',
    'BigInt',
    'RegExp',
    'Date',
    'Promise',
    'Error',
    'TypeError',
    'RangeError',
    'SyntaxError',
    'ReferenceError',
    'EvalError',
    'URIError',
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'ArrayBuffer',
    'DataView',
    'JSON',
    'Math',
    'Reflect',
  ].forEach((name) => {
    const entry = globals[name];

    add(entry);

    if (typeof entry === 'function') {
      let prototype: unknown = undefined;

      try {
        prototype = (entry as { prototype?: unknown }).prototype;
      } catch {
        prototype = undefined;
      }

      add(prototype);
    }
  });

  try {
    const uint8 = globals.Uint8Array;

    if (typeof uint8 === 'function') {
      const prototype = (uint8 as { prototype?: object }).prototype;

      if (prototype) {
        add(prototype);
        add(Object.getPrototypeOf(prototype));
      }
    }
  } catch {
    // 忽略缺少 TypedArray 的运行时
  }

  try {
    add(Object.getPrototypeOf([][Symbol.iterator]()));
    add(Object.getPrototypeOf(''[Symbol.iterator]()));
    add(Object.getPrototypeOf(new Map()[Symbol.iterator]()));
    add(Object.getPrototypeOf(new Set()[Symbol.iterator]()));
  } catch {
    // 忽略缺少迭代器原型的运行时
  }

  return protectedObjects;
}

/** 采集 CryptoJS 对象图的自有属性基线，供脚本执行结束后原地恢复 */
function captureCryptoJsGraph(root: object): CryptoJsNodeSnapshot[] {
  const protectedObjects = collectHostProtectedObjects();
  const snapshots: CryptoJsNodeSnapshot[] = [];
  const visited = new Set<object>();
  const queue: object[] = [root];

  while (queue.length > 0 && snapshots.length < CRYPTO_JS_GRAPH_LIMIT) {
    const node = queue.shift() as object;

    if (visited.has(node) || protectedObjects.has(node)) {
      continue;
    }

    visited.add(node);
    cryptoJsGraphNodes.add(node);

    let keys: PropertyKey[] = [];
    let prototype: object | null = null;

    try {
      keys = [...Object.getOwnPropertyNames(node), ...Object.getOwnPropertySymbols(node)];
      prototype = Object.getPrototypeOf(node) as object | null;
    } catch {
      continue;
    }

    const descriptors = new Map<PropertyKey, PropertyDescriptor>();

    keys.forEach((key) => {
      let descriptor: PropertyDescriptor | undefined;

      try {
        descriptor = Object.getOwnPropertyDescriptor(node, key);
      } catch {
        return;
      }

      if (!descriptor) {
        return;
      }

      descriptors.set(key, descriptor);

      if (!('value' in descriptor)) {
        return;
      }

      const value = descriptor.value;
      const isChild = (typeof value === 'object' && value !== null) || typeof value === 'function';

      if (isChild) {
        queue.push(value as object);
      }
    });

    if (prototype) {
      queue.push(prototype);
    }

    snapshots.push({ node, descriptors });
  }

  return snapshots;
}

function resetCryptoJsCache(): void {
  initialized = false;
  warningReported = false;
  initializationError = null;
  cachedCryptoJs = null;
  cryptoJsBaseline = null;
  cryptoJsGraphNodes = new WeakSet<object>();
}

/** 判断值是否是 CryptoJS 基线对象图中的节点（对象或函数） */
export function isCryptoJsGraphNode(value: unknown): boolean {
  if ((typeof value !== 'object' || value === null) && typeof value !== 'function') {
    return false;
  }

  return cryptoJsGraphNodes.has(value as object);
}

/**
 * 把 CryptoJS 对象图恢复为首次初始化后的基线。
 *
 * 书源脚本在宿主 globalThis 上直接 eval，能改写共享的 CryptoJS 及其嵌套对象；
 * 每次脚本执行结束后原地恢复既有属性并删除脚本新增属性，避免跨书源污染。
 * 若对象已被脚本冻结或锁定导致无法恢复，丢弃缓存，下次取用时重新求值干净实例。
 */
export function restoreCryptoJsState(): void {
  const baseline = cryptoJsBaseline;

  if (!baseline) {
    return;
  }

  let dirty = false;

  baseline.forEach(({ node, descriptors }) => {
    let keys: PropertyKey[] = [];

    try {
      keys = [...Object.getOwnPropertyNames(node), ...Object.getOwnPropertySymbols(node)];
    } catch {
      dirty = true;
      return;
    }

    keys.forEach((key) => {
      if (descriptors.has(key)) {
        return;
      }

      let current: PropertyDescriptor | undefined;

      try {
        current = Object.getOwnPropertyDescriptor(node, key);
      } catch {
        dirty = true;
        return;
      }

      if (!current) {
        return;
      }

      if (!current.configurable) {
        dirty = true;
        return;
      }

      try {
        if (!Reflect.deleteProperty(node, key)) {
          dirty = true;
        }
      } catch {
        dirty = true;
      }
    });

    descriptors.forEach((pristine, key) => {
      let current: PropertyDescriptor | undefined;

      try {
        current = Object.getOwnPropertyDescriptor(node, key);
      } catch {
        dirty = true;
        return;
      }

      if (current && descriptorsEqual(current, pristine)) {
        return;
      }

      try {
        if (!current || current.configurable) {
          Object.defineProperty(node, key, pristine);
        } else if ('value' in pristine && 'value' in current && current.writable) {
          Object.defineProperty(node, key, { ...current, value: pristine.value });
        } else {
          dirty = true;
        }
      } catch {
        dirty = true;
      }
    });
  });

  if (dirty) {
    resetCryptoJsCache();
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }

  return String(error);
}

/**
 * 读取宿主的安全随机源。
 *
 * Node 与支持 Web Crypto 的环境有 crypto.getRandomValues；RN 的 Hermes 上 crypto
 * 可能是只读 getter（解释器执行脚本时也会临时把它换成可写属性），读不到或读取
 * 抛错时不抛出，交给调用方退回 Math.random。
 */
function readHostCrypto(): HostCryptoLike | null {
  try {
    const host = globalThis as unknown as { crypto?: HostCryptoLike };
    const candidate = host.crypto;

    if (candidate && typeof candidate.getRandomValues === 'function') {
      return candidate;
    }
  } catch {
    // 只读 getter 异常或宿主没有 crypto 时走 Math.random 兜底
  }

  return null;
}

/**
 * 在解释器覆盖 globalThis.crypto 之前预抓宿主安全随机源。
 *
 * CryptoJS 改为按需初始化后，首次求值可能发生在脚本执行窗口内；提前抓取并绑定
 * getRandomValues，保证 WordArray.random 仍优先使用宿主安全随机源。
 */
export function captureHostCryptoRandomSource(): void {
  if (hostCryptoRandomSource === undefined) {
    hostCryptoRandomSource = readHostCrypto();
  }
}

/**
 * 生成 WordArray.random 使用的 32 位随机字。
 *
 * 优先使用进入脚本窗口前预抓的宿主 crypto；安全随机源缺失或单次调用失败时
 * 退回 Math.random，保证书源加密不因随机源不可用而崩溃。
 */
function createRandomWord(): () => number {
  const hostCrypto =
    hostCryptoRandomSource !== undefined ? hostCryptoRandomSource : readHostCrypto();
  const getRandomValues = hostCrypto?.getRandomValues;

  if (hostCrypto && typeof getRandomValues === 'function') {
    return () => {
      try {
        const buffer = new Uint32Array(1);

        getRandomValues.call(hostCrypto, buffer);

        return buffer[0] >>> 0;
      } catch {
        return (Math.random() * RANDOM_WORD_RANGE) >>> 0;
      }
    };
  }

  return () => (Math.random() * RANDOM_WORD_RANGE) >>> 0;
}

/**
 * 按 Legado SharedJsScope 的做法替换 WordArray.random。
 *
 * 与参考实现一致：每 4 字节推入一个随机字，最后按原字节数创建 WordArray。
 * crypto-js 自带实现依赖初始化时找到的 crypto 模块，在 RN/离线环境会抛错。
 */
function patchWordArrayRandom(cryptoJs: MutableCryptoJs): boolean {
  const wordArray = cryptoJs.lib?.WordArray;

  if (!wordArray || typeof wordArray.create !== 'function') {
    return false;
  }

  const nextRandomWord = createRandomWord();

  wordArray.random = (nBytes: number): WordArrayLike => {
    const words: number[] = [];

    for (let index = 0; index < nBytes; index += 4) {
      words.push(
        deterministicRandomWordSource ? deterministicRandomWordSource() : nextRandomWord(),
      );
    }

    return wordArray.create(words, nBytes);
  };

  return true;
}

/**
 * 在隔离的函数作用域里求值内嵌源码。
 *
 * 参数显式屏蔽 module / exports / define / require 与 window / self / global /
 * globalThis，这样 UMD 包装走 CommonJS 分支，既不会碰宿主全局，也不会动态
 * require 宿主模块；兼容两类产物：顶层声明 CryptoJS 的打包版本，以及把对象挂到
 * module.exports 或 root.CryptoJS 的经典 UMD 版本。
 */
function evaluateCryptoJsSource(): unknown {
  const moduleShim: CryptoJsShimModule = { exports: {} };
  const exportsShim = moduleShim.exports;
  const sandboxRoot: Record<string, unknown> = {};
  const factorySource = [
    '(function(module, exports, define, require, window, self, global, globalThis, root) {',
    CRYPTO_JS_SOURCE,
    `;var __cryptoJsResult = typeof ${CRYPTO_JS_GLOBAL_NAME} !== "undefined" ? ${CRYPTO_JS_GLOBAL_NAME} : null;`,
    'if (!__cryptoJsResult && module && module.exports && module.exports !== exports) {',
    '  __cryptoJsResult = module.exports;',
    '}',
    'if (!__cryptoJsResult && root && root.CryptoJS) {',
    '  __cryptoJsResult = root.CryptoJS;',
    '}',
    'return __cryptoJsResult;',
    '})',
  ].join('\n');
  if (!cryptoJsHostEval) {
    throw new Error('当前运行环境不支持 eval');
  }

  const factory = cryptoJsHostEval(factorySource) as (...args: unknown[]) => unknown;
  const result = factory.call(
    sandboxRoot,
    moduleShim,
    exportsShim,
    undefined,
    undefined,
    sandboxRoot,
    sandboxRoot,
    sandboxRoot,
    sandboxRoot,
    sandboxRoot,
  );

  return result ?? sandboxRoot.CryptoJS ?? null;
}

function initializeCryptoJs(): void {
  if (initialized) {
    return;
  }

  initialized = true;

  try {
    const evaluated = evaluateCryptoJsSource();

    if (!evaluated || (typeof evaluated !== 'object' && typeof evaluated !== 'function')) {
      initializationError = 'CryptoJS 初始化失败：求值结果不是对象';
      return;
    }

    const candidate = evaluated as MutableCryptoJs;

    if (!patchWordArrayRandom(candidate)) {
      initializationError = 'CryptoJS 初始化失败：缺少 lib.WordArray';
      return;
    }

    cryptoJsBaseline = captureCryptoJsGraph(candidate);
    cachedCryptoJs = candidate;
  } catch (error) {
    initializationError = `CryptoJS 初始化失败：${describeError(error)}`;
  }
}

/**
 * 获取书源脚本用的全局 CryptoJS 对象。
 *
 * 首次调用时求值并缓存，之后复用同一个对象；求值失败返回 null，并通过 onWarning
 * 告警一次，调用方仍可继续执行不依赖 CryptoJS 的脚本。
 */
export function getCryptoJs(onWarning?: (message: string) => void): CryptoJsModule | null {
  initializeCryptoJs();

  if (!cachedCryptoJs && initializationError && onWarning && !warningReported) {
    warningReported = true;
    onWarning(initializationError);
  }

  return cachedCryptoJs;
}
