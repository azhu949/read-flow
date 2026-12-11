import { createRepositories, getDatabase, type Repositories } from '@/database';
import type { BookGroup } from '@/domain';
import { AppError, toAppError } from '@/utils/errors';
import { createId } from '@/utils/id';

/**
 * 书籍分组服务。
 *
 * 分组只保存名称与排序；书籍归属通过 books.group_id 维护，
 * 删除分组时由外键 ON DELETE SET NULL 把书移回未分组。
 */

export interface BookGroupWithCount extends BookGroup {
  bookCount: number;
}

interface BookGroupCountRow {
  id: string;
  name: string;
  sort_order: number;
  created_at: number;
  updated_at: number;
  book_count: number;
}

async function withRepositories<T>(task: (repositories: Repositories) => Promise<T>): Promise<T> {
  const db = await getDatabase();
  return task(createRepositories(db));
}

function normalizeName(value: string): string {
  return value.trim();
}

/** 读取全部分组及每个分组下的书籍数，按排序值与名称排列 */
export async function loadBookGroups(): Promise<BookGroupWithCount[]> {
  try {
    const db = await getDatabase();
    const rows = await db.getAllAsync<BookGroupCountRow>(
      `SELECT g.id, g.name, g.sort_order, g.created_at, g.updated_at, COUNT(b.id) AS book_count
       FROM book_groups g
       LEFT JOIN books b ON b.group_id = g.id
       GROUP BY g.id
       ORDER BY g.sort_order ASC, g.name ASC`,
    );

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      bookCount: row.book_count,
    }));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '读取书籍分组失败');
  }
}

/** 新建分组，名称去空白后不能为空且不能与已有分组重名 */
export async function createBookGroup(input: string): Promise<BookGroup> {
  const name = normalizeName(input);

  if (!name) {
    throw new AppError('VALIDATION_FAILED', '分组名称不能为空');
  }

  try {
    return await withRepositories(async (repositories) => {
      const groups = await repositories.groups.list();
      const duplicated = groups.some((group) => group.name.toLowerCase() === name.toLowerCase());

      if (duplicated) {
        throw new AppError('VALIDATION_FAILED', '已有同名分组');
      }

      const now = Date.now();
      const group: BookGroup = {
        id: createId('group'),
        name,
        sortOrder: groups.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 1,
        createdAt: now,
        updatedAt: now,
      };

      await repositories.groups.save(group);
      return group;
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'DATABASE_QUERY_FAILED', '新建分组失败');
  }
}

/** 重命名分组，同样校验非空与重名 */
export async function renameBookGroup(groupId: string, input: string): Promise<void> {
  const name = normalizeName(input);

  if (!name) {
    throw new AppError('VALIDATION_FAILED', '分组名称不能为空');
  }

  try {
    await withRepositories(async (repositories) => {
      const group = await repositories.groups.getById(groupId);

      if (!group) {
        throw new AppError('NOT_FOUND', '分组不存在或已被删除');
      }

      const groups = await repositories.groups.list();
      const duplicated = groups.some(
        (item) => item.id !== groupId && item.name.toLowerCase() === name.toLowerCase(),
      );

      if (duplicated) {
        throw new AppError('VALIDATION_FAILED', '已有同名分组');
      }

      await repositories.groups.save({ ...group, name, updatedAt: Date.now() });
    });
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }

    throw toAppError(error, 'DATABASE_QUERY_FAILED', '重命名分组失败');
  }
}

/** 删除分组，组内书籍由外键约束自动回到未分组 */
export async function deleteBookGroup(groupId: string): Promise<void> {
  try {
    await withRepositories((repositories) => repositories.groups.remove(groupId));
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '删除分组失败');
  }
}

/** 按传入顺序重写分组排序值，用于上移/下移 */
export async function updateBookGroupOrder(orderedIds: string[]): Promise<void> {
  if (orderedIds.length === 0) {
    return;
  }

  try {
    const db = await getDatabase();
    const now = Date.now();

    await db.withTransactionAsync(async () => {
      for (let index = 0; index < orderedIds.length; index += 1) {
        await db.runAsync('UPDATE book_groups SET sort_order = ?, updated_at = ? WHERE id = ?', [
          index,
          now,
          orderedIds[index],
        ]);
      }
    });
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '保存分组排序失败');
  }
}

/** 把一批书籍移动到指定分组，groupId 传 null 表示移回未分组 */
export async function moveBooksToGroup(bookIds: string[], groupId: string | null): Promise<number> {
  if (bookIds.length === 0) {
    return 0;
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const now = Date.now();
    let moved = 0;

    await db.withTransactionAsync(async () => {
      moved = await repositories.books.updateGroup(bookIds, groupId, now);
    });

    return moved;
  } catch (error) {
    throw toAppError(error, 'DATABASE_QUERY_FAILED', '移动书籍分组失败');
  }
}
