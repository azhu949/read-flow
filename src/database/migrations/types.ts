/**
 * 迁移描述。每条迁移包含一组幂等的 DDL 语句。
 */
export interface Migration {
  /** 从 1 开始严格递增的版本号 */
  version: number;
  /** 迁移名称，写入 schema_migrations 便于排查 */
  name: string;
  statements: readonly string[];
}
