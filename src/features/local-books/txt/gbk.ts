import { GBK_TABLE } from './gbkTable';

/**
 * 内置 GBK 解码。
 *
 * Hermes 不保证提供 gb18030 的 TextDecoder，这里用生成的映射表兜底。
 * 双字节区覆盖 GBK 常用汉字；GB18030 四字节扩展区字符较少见，
 * 统一输出 U+FFFD，由上层按替换字符比例判断解码是否可信。
 */

const GBK_TABLE_WIDTH = 190;
const REPLACEMENT_CODE = 0xfffd;

export function decodeGbk(bytes: Uint8Array): string {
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
      } else if (trail >= 0x40 && trail <= 0xfe && trail !== 0x7f) {
        const offset = (lead - 0x81) * GBK_TABLE_WIDTH + (trail - 0x40 - (trail > 0x7f ? 1 : 0));
        const code = GBK_TABLE.charCodeAt(offset);
        units.push(Number.isNaN(code) ? REPLACEMENT_CODE : code);
        index += 2;
      } else if (trail >= 0x30 && trail <= 0x39) {
        const third = bytes[index + 2];
        const fourth = bytes[index + 3];
        const isFourByte =
          third !== undefined &&
          fourth !== undefined &&
          third >= 0x81 &&
          third <= 0xfe &&
          fourth >= 0x30 &&
          fourth <= 0x39;

        units.push(REPLACEMENT_CODE);
        index += isFourByte ? 4 : 1;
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
