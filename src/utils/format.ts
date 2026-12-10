/**
 * 展示层格式化工具。
 */

const minute = 60 * 1000;
const hour = 60 * minute;
const day = 24 * hour;

/**
 * 相对时间：刚刚 / 5 分钟前 / 3 小时前 / 2 天前 / 2025-06-01
 */
export function formatRelativeTime(timestamp: number, now: number = Date.now()): string {
  const diff = now - timestamp;

  if (diff < 0) {
    return '刚刚';
  }

  if (diff < minute) {
    return '刚刚';
  }

  if (diff < hour) {
    return `${Math.floor(diff / minute)} 分钟前`;
  }

  if (diff < day) {
    return `${Math.floor(diff / hour)} 小时前`;
  }

  if (diff < 7 * day) {
    return `${Math.floor(diff / day)} 天前`;
  }

  const date = new Date(timestamp);
  const month = `${date.getMonth() + 1}`.padStart(2, '0');
  const dayOfMonth = `${date.getDate()}`.padStart(2, '0');
  return `${date.getFullYear()}-${month}-${dayOfMonth}`;
}

/**
 * 数字缩写：12300 -> 1.2 万
 */
export function formatCount(value: number): string {
  if (value < 10000) {
    return `${value}`;
  }

  const wan = value / 10000;
  return `${wan >= 100 ? Math.round(wan) : wan.toFixed(1)} 万`;
}

/**
 * 阅读进度：0.4213 -> 42%
 */
export function formatPercent(ratio: number): string {
  const clamped = Math.min(1, Math.max(0, ratio));
  return `${Math.round(clamped * 100)}%`;
}
