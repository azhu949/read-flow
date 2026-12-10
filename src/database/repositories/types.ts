/**
 * Repository 接口定义。
 *
 * UI 与业务层只通过接口访问数据，禁止在组件中直接执行 SQL。
 * Phase 1 只实现书架、书源、设置、阅读进度四组基础能力。
 */

import type { AppSetting, Book, BookSource, BookSourceGroup, ReadingProgress } from '@/domain';
import type { SqlDatabase } from '../sqlite';

export interface BookQuery {
  /** 按书名或作者模糊匹配 */
  keyword?: string;
  /** undefined 表示不过滤；null 表示未分组 */
  groupId?: string | null;
  limit?: number;
}

export interface BookRepository {
  list(query?: BookQuery): Promise<Book[]>;
  getById(id: string): Promise<Book | null>;
  save(book: Book): Promise<void>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
}

export interface BookSourceQuery {
  keyword?: string;
  enabledOnly?: boolean;
  groupId?: string | null;
}

export interface BookSourceRepository {
  list(query?: BookSourceQuery): Promise<BookSource[]>;
  getById(id: string): Promise<BookSource | null>;
  save(source: BookSource): Promise<void>;
  remove(id: string): Promise<void>;
  count(): Promise<number>;
  countEnabled(): Promise<number>;
  listGroups(): Promise<BookSourceGroup[]>;
}

export interface SettingsRepository {
  get(key: string): Promise<string | null>;
  getAll(): Promise<AppSetting[]>;
  set(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export interface ReadingProgressRepository {
  get(bookId: string): Promise<ReadingProgress | null>;
  save(progress: ReadingProgress): Promise<void>;
  remove(bookId: string): Promise<void>;
}

export interface Repositories {
  books: BookRepository;
  sources: BookSourceRepository;
  settings: SettingsRepository;
  progress: ReadingProgressRepository;
}

export type RepositoryFactory<T> = (db: SqlDatabase) => T;
