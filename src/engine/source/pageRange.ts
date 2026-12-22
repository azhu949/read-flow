/** 替换 `<1,2,3>` 形式的页码区间：页码超出时取最后一个 */
const PAGE_RANGE_PATTERN = /<([^<>]*?)>/g;

export function replacePageRanges(template: string, page: number): string {
  return template.replace(PAGE_RANGE_PATTERN, (match, content: string) => {
    const pages = content.split(',').map((item) => item.trim());

    if (pages.length === 0) {
      return match;
    }

    const index = page < pages.length ? page - 1 : pages.length - 1;

    return pages[index] ?? match;
  });
}
