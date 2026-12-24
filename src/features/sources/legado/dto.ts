/**
 * Legado 书源原始格式。
 *
 * 只声明导入时需要读取的字段，其余字段通过索引签名原样保留：
 * 导入后完整写入 book_sources.raw_config，避免丢失暂未支持的规则。
 */
export interface LegadoSourceDTO {
  bookSourceName?: unknown;
  bookSourceUrl?: unknown;
  bookSourceGroup?: unknown;
  bookSourceComment?: unknown;
  customOrder?: unknown;
  weight?: unknown;
  /** 最后更新时间与响应时间（书源元数据，仅保留/排序用） */
  lastUpdateTime?: unknown;
  respondTime?: unknown;
  enabled?: unknown;
  enabledSearch?: unknown;
  enabledExplore?: unknown;
  /** JS 单文件书源主脚本；存在时书源按 mainJs 流程执行 */
  mainJs?: unknown;
  [key: string]: unknown;
}
