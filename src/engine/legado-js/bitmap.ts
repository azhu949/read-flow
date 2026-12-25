import { base64DecodeToBytes, base64EncodeBytes } from './encoding';
import type { SourceWebViewRequest, SourceWebViewResult } from '../network/webView';

export type BitmapWebView = (request: SourceWebViewRequest) => SourceWebViewResult;

// 与正文图片下载上限一致，限制脚本传入的字节和浏览器画布大小。
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const MAX_CANVAS_PIXELS = 8 * 1024 * 1024;

interface Region {
  html: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** 只允许位图格式。原始 URL、脚本、请求头均不传入绘图页面。 */
function rasterMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif';
  if (head.startsWith('BM')) return 'image/bmp';
  return null;
}

/** 借用解释器的 WebView 挂起与重放，保持 decode/createBitmap/compress 同步调用语义。 */
export function createBitmapBridge(run: BitmapWebView) {
  const regions = new WeakMap<object, Region>();
  function bitmap(region: Region) {
    const { html, left, top, width, height } = region;
    const value = {
      getWidth: () => width,
      getHeight: () => height,
      compress(format: string, quality: number, output: { write: (bytes: Uint8Array) => void }) {
        if (format !== 'image/jpeg' && format !== 'image/png' && format !== 'image/webp')
          return false;
        if (
          !Number.isFinite(quality) ||
          quality < 0 ||
          quality > 100 ||
          width * height > MAX_CANVAS_PIXELS ||
          width > 16384 ||
          height > 16384
        )
          return false;
        const js = `(function(){
          var canvas = document.createElement('canvas');
          canvas.width = ${width};
          canvas.height = ${height};
          var ctx = canvas.getContext('2d');
          ctx.drawImage(document.images[0], ${left}, ${top}, ${width}, ${height}, 0, 0, ${width}, ${height});
          return canvas.toDataURL('${format}', ${quality / 100});
        })()`;
        const encoded = run({ html, js, delayMs: 1 }).body;
        const prefix = `data:${format};base64,`;
        if (!encoded.startsWith(prefix) || encoded.length > MAX_INPUT_BYTES * 1.4) return false;
        const bytes = base64DecodeToBytes(encoded.slice(prefix.length));
        if (!bytes.length) return false;
        output.write(bytes);
        return true;
      },
    };
    regions.set(value, region);
    return value;
  }
  return {
    BitmapFactory: {
      decodeByteArray(data: number[] | Uint8Array, offset: number, length: number) {
        if (
          (!Array.isArray(data) && !(data instanceof Uint8Array)) ||
          !Number.isInteger(offset) ||
          !Number.isInteger(length) ||
          offset < 0 ||
          length <= 0 ||
          length > MAX_INPUT_BYTES ||
          offset + length > data.length
        )
          return null;
        const bytes = new Uint8Array(length);
        for (let i = 0; i < length; i++) bytes[i] = data[offset + i];
        const mime = rasterMime(bytes);
        if (!mime) return null;
        const html = `<!doctype html><meta name="viewport" content="width=device-width"><img src="data:${mime};base64,${base64EncodeBytes(bytes)}">`;
        const size = run({
          html,
          js: 'JSON.stringify([document.images[0].naturalWidth,document.images[0].naturalHeight])',
          delayMs: 1,
        }).body;
        if (!/^\[\d+,\d+\]$/.test(size)) return null;
        const [width, height] = JSON.parse(size) as number[];
        if (!width || !height || width * height > 64 * 1024 * 1024) return null;
        return bitmap({ html, left: 0, top: 0, width, height });
      },
    },
    Bitmap: {
      CompressFormat: { JPEG: 'image/jpeg', PNG: 'image/png', WEBP: 'image/webp' },
      createBitmap(source: object, x: number, y: number, width: number, height: number) {
        const parent = regions.get(source);
        if (
          !parent ||
          ![x, y, width, height].every(Number.isSafeInteger) ||
          x < 0 ||
          y < 0 ||
          width < 1 ||
          height < 1 ||
          x + width > parent.width ||
          y + height > parent.height
        ) {
          throw new Error('位图裁切区域超出原图范围');
        }
        return bitmap({
          html: parent.html,
          left: parent.left + x,
          top: parent.top + y,
          width,
          height,
        });
      },
    },
  };
}
