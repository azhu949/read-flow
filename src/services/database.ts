import { initializeDatabase, type DatabaseInitResult } from '@/database';
import { toAppError } from '@/utils/errors';
import { logger } from '@/utils/logger';

/**
 * 应用启动时初始化本地数据库。
 * 页面与组件不得直接调用数据库客户端。
 */
export async function bootstrapDatabase(): Promise<DatabaseInitResult> {
  try {
    logger.info('开始初始化本地数据库');
    const result = await initializeDatabase();
    logger.info(`数据库就绪，版本 ${result.toVersion}，共 ${result.tables.length} 张表`);
    return result;
  } catch (error) {
    logger.error('数据库初始化失败', error);
    throw toAppError(error, 'DATABASE_INIT_FAILED', '数据库初始化失败，请重试');
  }
}
