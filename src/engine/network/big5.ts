import { BIG5_TABLE } from './big5Table';

/**
 * 内置 Big5 解码。
 *
 * Hermes 不保证提供 big5 的 TextDecoder，这里用生成的映射表兜底。
 * 覆盖 Big5 双字节区；无法映射的码位输出 U+FFFD，由上层按替换字符比例判断是否可信。
 */

const BIG5_TABLE_WIDTH = 157;
const REPLACEMENT_CODE = 0xfffd;

export function decodeBig5(bytes: Uint8Array): string {
  const parts: string[] = [];
  let units: number[] = [];
  let index = 0;

  const flush = () => {
    if (units.length > 0) {
      parts.push(String.fromCharCode.apply(null, units));
      units = [];
    }
  };

  while (index < bytes.length) {
    const lead = bytes[index];

    if (lead === undefined) {
      break;
    }

    if (lead < 0x80) {
      units.push(lead);
      index += 1;
    } else if (lead >= 0x81 && lead <= 0xfe) {
      const trail = bytes[index + 1];

      if (trail === undefined) {
        units.push(REPLACEMENT_CODE);
        index += 1;
      } else if ((trail >= 0x40 && trail <= 0x7e) || (trail >= 0xa1 && trail <= 0xfe)) {
        const offset =
          (lead - 0x81) * BIG5_TABLE_WIDTH + (trail <= 0x7e ? trail - 0x40 : trail - 0xa1 + 63);
        const code = BIG5_TABLE.charCodeAt(offset);
        units.push(Number.isNaN(code) ? REPLACEMENT_CODE : code);
        index += 2;
      } else {
        units.push(REPLACEMENT_CODE);
        index += 1;
      }
    } else {
      units.push(REPLACEMENT_CODE);
      index += 1;
    }

    if (units.length >= 8192) {
      flush();
    }
  }

  flush();
  return parts.join('');
}
