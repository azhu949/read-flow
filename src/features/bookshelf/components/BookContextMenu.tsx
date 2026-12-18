import { Link } from 'expo-router';
import type { ReactElement } from 'react';

import type { BookGroup, BookWithProgress } from '@/domain';

interface BookContextMenuProps {
  book: BookWithProgress;
  /** 可移入的自定义分组；没有分组时不显示「移动到分组」 */
  groups: readonly BookGroup[];
  onRead: (book: BookWithProgress) => void;
  onOpenDetail: (book: BookWithProgress) => void;
  onToggleFavorite: (book: BookWithProgress) => void;
  /** groupId 为 null 表示移出分组，回到「未分组」 */
  onMoveToGroup: (book: BookWithProgress, groupId: string | null) => void;
  onRemove: (book: BookWithProgress) => void;
  /**
   * 书封、书籍行或继续阅读卡片。
   * 点按由链接注入 onPress 直接打开阅读页，子组件不要再传 onPress；
   * 也不要给子组件传数组形式的 style，链接内部的 Slot 在开发模式下会直接报错。
   */
  children: ReactElement;
}

/**
 * 长按书籍弹出系统上下文菜单（iOS 原生 UIContextMenu，长按时书籍会被抬起），点按直接进入阅读页。
 *
 * 借用 expo-router 的 Link.Menu 实现：不传 Link.Preview 时，抬起的预览就是书籍视图本身，
 * 也不用给每本书单独挂一个 SwiftUI 宿主视图。只在 iOS 生效，其他平台只保留点按跳转。
 */
export function BookContextMenu({
  book,
  groups,
  onRead,
  onOpenDetail,
  onToggleFavorite,
  onMoveToGroup,
  onRemove,
  children,
}: BookContextMenuProps) {
  const currentGroupId = book.groupId ?? null;

  return (
    <Link href={{ pathname: '/reader/[id]', params: { id: book.id } }} push asChild>
      <Link.Trigger>{children}</Link.Trigger>

      <Link.Menu>
        <Link.MenuAction icon="book" onPress={() => onRead(book)}>
          {book.lastReadAt === null ? '开始阅读' : '继续阅读'}
        </Link.MenuAction>

        <Link.MenuAction icon="info.circle" onPress={() => onOpenDetail(book)}>
          书籍详情
        </Link.MenuAction>

        <Link.MenuAction
          icon={book.isFavorite ? 'star.slash' : 'star'}
          onPress={() => onToggleFavorite(book)}
        >
          {book.isFavorite ? '取消收藏' : '收藏'}
        </Link.MenuAction>

        {groups.length > 0 ? (
          <Link.Menu title="移动到分组" icon="folder">
            <Link.MenuAction
              isOn={currentGroupId === null}
              onPress={() => onMoveToGroup(book, null)}
            >
              未分组
            </Link.MenuAction>

            {groups.map((group) => (
              <Link.MenuAction
                key={group.id}
                isOn={currentGroupId === group.id}
                onPress={() => onMoveToGroup(book, group.id)}
              >
                {group.name}
              </Link.MenuAction>
            ))}
          </Link.Menu>
        ) : null}

        {/* 危险操作单独成组，菜单里会用分隔线隔开 */}
        <Link.Menu inline>
          <Link.MenuAction icon="trash" destructive onPress={() => onRemove(book)}>
            移出书架
          </Link.MenuAction>
        </Link.Menu>
      </Link.Menu>
    </Link>
  );
}
