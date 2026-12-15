import type { SqlDatabase } from '../sqlite';

/**
 * 迁移描述。每条迁移包含一组幂等的 DDL 语句，或者一个自定义执行体。
 */
export interface Migration {
  /** 从 1 开始严格递增的版本号 */
  version: number;
  /** 迁移名称，写入 schema_migrations 便于排查 */
  name: string;
  /** 静态语句；使用 apply 时可以为空数组 */
  statements: readonly string[];
  /**
   * 自定义执行体：存在时由迁移自己控制事务与提交粒度，runner 不再包一层事务。
   * 用于数据量很大、需要分批提交的回填。
   */
  apply?: (db: SqlDatabase) => Promise<void>;
  /** 为 true 时 apply 失败只记告警并照常记录版本，不阻断启动 */
  bestEffort?: boolean;
}
