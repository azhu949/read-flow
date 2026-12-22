/**
 * 发现页 InfoMap 宿主对象。
 *
 * Legado 的 InfoMap 是 MutableMap<String, String>，脚本既用下标读写
 * （infoMap['键'] = 值），也调用 get / put / remove / containsKey / saveNow 等方法。
 * 这里用 Proxy 同时提供两种写法；非 direct 模式下先写工作副本，调用 saveNow / save
 * 时才提交回调，对应 InfoMap 只有 saveNow 才落缓存的语义。
 */

export interface InfoMapHostOptions {
  /** 初始值（非 direct 模式会复制一份工作副本） */
  initial?: Record<string, string>;
  /** 直接操作的外部 map（登录界面的 infoMap），不复制也不提交 */
  directTarget?: Record<string, string>;
  /** saveNow 提交时回调工作副本（会话持久化写入 state.infoMap） */
  onSave?: (snapshot: Record<string, string>) => void;
}

function normalizeValue(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

export function createInfoMapHost(options: InfoMapHostOptions = {}): Record<string, unknown> {
  const direct = options.directTarget;
  const data: Record<string, string> = direct ?? { ...(options.initial ?? {}) };
  const hasOwn = (key: string): boolean => Object.prototype.hasOwnProperty.call(data, key);
  let needSave = false;

  const commit = (): void => {
    needSave = false;

    if (!direct) {
      options.onSave?.({ ...data });
    }
  };

  const methods: Record<string, unknown> = {
    get: (...args: unknown[]): unknown => {
      // Android InfoMap.get() 无参返回整个 map，带参按 key 取值
      if (args.length === 0) {
        return { ...data };
      }

      const key = String(args[0]);

      return hasOwn(key) ? data[key] : '';
    },
    put: (key: unknown, value: unknown): unknown => {
      const name = String(key);
      const previous = hasOwn(name) ? data[name] : null;

      data[name] = normalizeValue(value);

      return previous;
    },
    remove: (key: unknown): unknown => {
      const name = String(key);
      const previous = hasOwn(name) ? data[name] : null;

      delete data[name];

      return previous;
    },
    containsKey: (key: unknown): boolean => hasOwn(String(key)),
    containsValue: (value: unknown): boolean =>
      Object.values(data).some((item) => item === normalizeValue(value)),
    putAll: (other: unknown): void => {
      if (!other || typeof other !== 'object') {
        return;
      }

      Object.keys(other as Record<string, unknown>).forEach((key) => {
        data[key] = normalizeValue((other as Record<string, unknown>)[key]);
      });
    },
    clear: (): void => {
      Object.keys(data).forEach((key) => {
        delete data[key];
      });
    },
    keys: (): string[] => Object.keys(data),
    values: (): string[] => Object.values(data),
    entries: (): [string, string][] => Object.entries(data),
    isEmpty: (): boolean => Object.keys(data).length === 0,
    save: (...args: unknown[]): void => {
      const need = args.length > 1 ? Boolean(args[1]) : true;

      if (need) {
        needSave = true;
        commit();
      }
    },
    saveNow: (): void => {
      commit();
    },
    toJSON: (): Record<string, string> => ({ ...data }),
    toString: (): string => JSON.stringify(data),
  };

  return new Proxy(data, {
    get(target, property, receiver) {
      if (property === 'size') {
        return Object.keys(target).length;
      }

      if (property === 'needSave') {
        return needSave;
      }

      if (typeof property === 'string' && Object.prototype.hasOwnProperty.call(methods, property)) {
        return methods[property];
      }

      // 与 JS 参考的 InfoMap.get 一致：未命中的下标读取返回空串
      if (typeof property === 'string' && !(property in target)) {
        return '';
      }

      return Reflect.get(target, property, receiver);
    },
    set(target, property, value) {
      if (typeof property === 'string') {
        target[property] = normalizeValue(value);
        return true;
      }

      return Reflect.set(target, property, value);
    },
    has(target, property) {
      if (typeof property === 'string' && Object.prototype.hasOwnProperty.call(methods, property)) {
        return true;
      }

      return Reflect.has(target, property);
    },
    deleteProperty(target, property) {
      if (typeof property === 'string') {
        delete target[property];
        return true;
      }

      return Reflect.deleteProperty(target, property);
    },
    ownKeys(target) {
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(target, property) {
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
}
