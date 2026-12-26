import { parseHtml, textOf, type HtmlNode } from '@/engine/rule/html';
import { parseIntroBookAction } from '@/engine/source/legadoIntro';
import { htmlToText } from '@/features/local-books/epub/html';

export interface IntroBook {
  id: string;
  name: string;
  coverUrl: string | null;
}

interface IntroGroup {
  title: string;
  books: IntroBook[];
}

interface BookIntro {
  text: string;
  extra: string;
  groups: IntroGroup[];
}

function findSection(item: HtmlNode): HtmlNode | null {
  for (let node = item.parentNode; node; node = node.parentNode) {
    if (node.getAttribute('class')?.split(/\s+/).includes('section')) return node;
  }
  return null;
}

/** 将 useweb 中的简介、补充资料和可打开的作品分开，网页代码不进入阅读器。 */
export function parseBookIntro(intro: string): BookIntro {
  if (!/^\s*<useweb>/i.test(intro)) return { text: intro, extra: '', groups: [] };
  try {
    const document = parseHtml(intro);
    const root = document.querySelector('useweb') ?? document;
    root
      .querySelectorAll('script,style,template,noscript,iframe,object,[hidden]')
      .forEach((node) => node.remove());
    const groups = new Map<HtmlNode, IntroGroup>();
    const seen = new Map<IntroGroup, Set<string>>();
    for (const node of root.querySelectorAll('[onclick]')) {
      const action = parseIntroBookAction(node.getAttribute('onclick') ?? '');
      if (!action) continue;
      const section = findSection(node) ?? root;
      let group = groups.get(section);
      if (!group) {
        const heading = section === root ? null : section.querySelector('.section-title');
        group = { title: (heading && textOf(heading)) || '关联书籍', books: [] };
        groups.set(section, group);
        seen.set(group, new Set());
        heading?.remove();
      }
      const src = node.querySelector('img')?.getAttribute('src')?.trim() ?? '';
      const ids = seen.get(group);
      if (!ids?.has(action.id)) {
        ids?.add(action.id);
        group.books.push({ ...action, coverUrl: /^https?:\/\/[^\s]+$/i.test(src) ? src : null });
      }
      node.remove();
    }
    // 网页复制和分页按钮没有原生动作，不能把这些标签当作正文展示。
    root.querySelectorAll('button').forEach((node) => node.remove());
    const summary = root.querySelector('.intro-text');
    if (!summary)
      return { text: htmlToText(root.toString()), extra: '', groups: [...groups.values()] };
    const text = htmlToText(summary.toString());
    findSection(summary)?.querySelector('.section-title')?.remove();
    summary.remove();
    const sections = root.querySelectorAll('.section');
    const extra = htmlToText(
      sections.length ? sections.map((node) => node.toString()).join('\n') : root.toString(),
    );
    return { text, extra, groups: [...groups.values()] };
  } catch {
    return { text: htmlToText(intro), extra: '', groups: [] };
  }
}
