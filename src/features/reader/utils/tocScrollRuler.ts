/**
 * 目录列表右侧自绘滚动条的几何换算。
 *
 * 书源预览页与阅读器的目录抽屉共用同一套算法，保证滑块长度与拖动比例一致。
 */

export interface TocScrollRuler {
  /** 轨道可用高度 */
  track: number;
  /** 可滚动距离 */
  range: number;
  /** 滑块高度 */
  thumb: number;
  /** 滑块可移动的最大距离 */
  maxTop: number;
}

/** 由内容与视口高度换算出滚动条几何，渲染与拖动共用 */
export function computeTocScrollRuler(
  contentHeight: number,
  viewportHeight: number,
): TocScrollRuler {
  const track = Math.max(viewportHeight - 8, 0);
  const range = Math.max(contentHeight - viewportHeight, 0);
  const thumb =
    contentHeight > 0 && track > 0
      ? Math.min(Math.max(32, (viewportHeight / contentHeight) * track), track)
      : 0;

  return { track, range, thumb, maxTop: Math.max(track - thumb, 0) };
}
