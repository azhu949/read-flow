/**
 * 「我的」页资料卡的问候语与每日一句。
 *
 * 只依赖当前时间，不读取阅读数据；每日一句按本地日期轮换，同一天内不变。
 */

export interface ReadingQuote {
  text: string;
  source: string;
}

const FIRST_QUOTE: ReadingQuote = {
  text: '读书破万卷，下笔如有神。',
  source: '杜甫《奉赠韦左丞丈二十二韵》',
};

const READING_QUOTES: readonly ReadingQuote[] = [
  FIRST_QUOTE,
  { text: '问渠那得清如许？为有源头活水来。', source: '朱熹《观书有感》' },
  { text: '旧书不厌百回读，熟读深思子自知。', source: '苏轼《送安惇秀才失解西归》' },
  { text: '粗缯大布裹生涯，腹有诗书气自华。', source: '苏轼《和董传留别》' },
  { text: '纸上得来终觉浅，绝知此事要躬行。', source: '陆游《冬夜读书示子聿》' },
  { text: '好读书，不求甚解；每有会意，便欣然忘食。', source: '陶渊明《五柳先生传》' },
  { text: '书卷多情似故人，晨昏忧乐每相亲。', source: '于谦《观书》' },
  { text: '读书之乐乐何如，绿满窗前草不除。', source: '翁森《四时读书乐》' },
  { text: '学而不思则罔，思而不学则殆。', source: '《论语·为政》' },
  { text: '知之者不如好之者，好之者不如乐之者。', source: '《论语·雍也》' },
  { text: '不积跬步，无以至千里；不积小流，无以成江海。', source: '《荀子·劝学》' },
  { text: '业精于勤，荒于嬉；行成于思，毁于随。', source: '韩愈《进学解》' },
  { text: '吾生也有涯，而知也无涯。', source: '《庄子·养生主》' },
  { text: '黑发不知勤学早，白首方悔读书迟。', source: '颜真卿《劝学》' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function toDate(timestamp: number | null): Date {
  return timestamp === null ? new Date() : new Date(timestamp);
}

/**
 * 按时段返回问候语。
 * timestamp 为空时取当前时间。
 */
export function getGreeting(timestamp: number | null): string {
  const hour = toDate(timestamp).getHours();

  if (hour < 5) {
    return '夜深了';
  }

  if (hour < 11) {
    return '早上好';
  }

  if (hour < 13) {
    return '中午好';
  }

  if (hour < 18) {
    return '下午好';
  }

  return '晚上好';
}

/**
 * 按本地日期取每日一句，同一天内结果不变。
 * timestamp 为空时取当前时间。
 */
export function pickDailyQuote(timestamp: number | null): ReadingQuote {
  const date = toDate(timestamp);
  const dayNumber = Math.floor(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );

  return READING_QUOTES[dayNumber % READING_QUOTES.length] ?? FIRST_QUOTE;
}
