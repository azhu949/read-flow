import { createRepositories, getDatabase } from '@/database';
import type { Book, BookGroup } from '@/domain';

/**
 * 开发环境示例数据。
 *
 * 仅用于在没有导入功能时验证「SQLite → Repository → 页面」链路，
 * 通过 __DEV__ 限制，生产构建不会执行。接入真实导入后应删除本文件。
 */

interface SampleBook {
  title: string;
  author: string;
  groupId: string | null;
  percent: number;
  chapterIndex: number;
  totalChapters: number;
  latestChapterTitle: string;
  /** 距今多少分钟前阅读，null 表示未读 */
  readMinutesAgo: number | null;
  createdDaysAgo: number;
  status: Book['status'];
}

const SAMPLE_BOOKS: readonly SampleBook[] = [
  {
    title: '山海旧闻录',
    author: '沈砚',
    groupId: 'sample-group-reading',
    percent: 0.42,
    chapterIndex: 12,
    totalChapters: 128,
    latestChapterTitle: '第十二章 雾里的灯',
    readMinutesAgo: 12,
    createdDaysAgo: 6,
    status: 'reading',
  },
  {
    title: '长夜书简',
    author: '周衍之',
    groupId: 'sample-group-reading',
    percent: 0.78,
    chapterIndex: 46,
    totalChapters: 96,
    latestChapterTitle: '第四十六章 归途',
    readMinutesAgo: 300,
    createdDaysAgo: 12,
    status: 'reading',
  },
  {
    title: '北境航线',
    author: '林停舟',
    groupId: 'sample-group-favorite',
    percent: 0.15,
    chapterIndex: 3,
    totalChapters: 210,
    latestChapterTitle: '第三章 冰原之上',
    readMinutesAgo: 2880,
    createdDaysAgo: 18,
    status: 'reading',
  },
  {
    title: '旧城咖啡馆',
    author: '许清和',
    groupId: 'sample-group-favorite',
    percent: 0,
    chapterIndex: 0,
    totalChapters: 64,
    latestChapterTitle: '第一章 雨天的客人',
    readMinutesAgo: null,
    createdDaysAgo: 2,
    status: 'unread',
  },
  {
    title: '星图残卷',
    author: '顾南舟',
    groupId: null,
    percent: 0,
    chapterIndex: 0,
    totalChapters: 152,
    latestChapterTitle: '第一章 观星者',
    readMinutesAgo: null,
    createdDaysAgo: 3,
    status: 'unread',
  },
  {
    title: '风起长安',
    author: '白鹭洲',
    groupId: null,
    percent: 0,
    chapterIndex: 0,
    totalChapters: 188,
    latestChapterTitle: '第一章 入城',
    readMinutesAgo: null,
    createdDaysAgo: 5,
    status: 'unread',
  },
];

const DAY = 24 * 60 * 60 * 1000;
const MINUTE = 60 * 1000;

/**
 * 写入示例书籍与阅读进度。重复调用不会产生重复数据。
 * @returns 写入的书籍数量，非开发环境返回 0
 */
export async function seedSampleBooks(): Promise<number> {
  if (!__DEV__) {
    return 0;
  }

  const db = await getDatabase();
  const repositories = createRepositories(db);
  const now = Date.now();

  const groups: BookGroup[] = [
    {
      id: 'sample-group-reading',
      name: '在追',
      sortOrder: 0,
      createdAt: now - 30 * DAY,
      updatedAt: now,
    },
    {
      id: 'sample-group-favorite',
      name: '收藏',
      sortOrder: 1,
      createdAt: now - 30 * DAY,
      updatedAt: now,
    },
  ];

  for (const group of groups) {
    await repositories.groups.save(group);
  }

  for (const [index, sample] of SAMPLE_BOOKS.entries()) {
    const id = `sample-book-${index + 1}`;
    const createdAt = now - sample.createdDaysAgo * DAY;
    const lastReadAt = sample.readMinutesAgo === null ? null : now - sample.readMinutesAgo * MINUTE;

    const book: Book = {
      id,
      title: sample.title,
      author: sample.author,
      coverUrl: null,
      intro: null,
      sourceId: null,
      groupId: sample.groupId,
      localPath: null,
      format: 'txt',
      status: sample.status,
      totalChapters: sample.totalChapters,
      latestChapterTitle: sample.latestChapterTitle,
      wordCount: null,
      isFavorite: sample.groupId === 'sample-group-favorite',
      createdAt,
      updatedAt: createdAt,
      lastReadAt,
    };

    await repositories.books.save(book);

    if (lastReadAt !== null) {
      await repositories.progress.save({
        bookId: id,
        chapterId: null,
        chapterIndex: sample.chapterIndex,
        paragraphIndex: 0,
        characterOffset: 0,
        percent: sample.percent,
        updatedAt: lastReadAt,
      });
    }
  }

  return SAMPLE_BOOKS.length;
}
