/**
 * 带兜底的 SVG 渲染。
 *
 * react-native-svg 自带的 SvgXml 在解析失败时会调用 onError（默认 console.error），
 * 开发环境下会直接弹出错误覆盖层，整个阅读页看起来就像崩溃了。
 * 这里改为自己调用 parse，解析失败静默降级为文字回退；
 * 另外保留错误边界，兜住渲染阶段的其他异常。
 */

import { Component, type ReactNode } from 'react';
import { parse, SvgAst, type JsxAST } from 'react-native-svg';

interface SafeSvgXmlProps {
  xml: string;
  width: number;
  height: number;
  fallback: ReactNode;
}

interface SafeSvgXmlState {
  failed: boolean;
}

/**
 * 解析书源给出的 SVG 字符串，只接受根节点为 svg 的文档。
 * 任何解析异常都返回 null，交给调用方渲染回退内容。
 */
function parseSafely(xml: string): JsxAST | null {
  if (typeof parse !== 'function') {
    return null;
  }

  try {
    const ast = parse(xml);
    return ast && ast.tag === 'svg' ? ast : null;
  } catch {
    return null;
  }
}

export class SafeSvgXml extends Component<SafeSvgXmlProps, SafeSvgXmlState> {
  state: SafeSvgXmlState = { failed: false };

  /** 同一个 xml 字符串只解析一次，避免父组件重渲染时重复解析 */
  private cachedXml: string | null = null;

  private cachedAst: JsxAST | null = null;

  static getDerivedStateFromError(): SafeSvgXmlState {
    return { failed: true };
  }

  private getAst(xml: string): JsxAST | null {
    if (this.cachedXml === xml) {
      return this.cachedAst;
    }

    const ast = parseSafely(xml);
    this.cachedXml = xml;
    this.cachedAst = ast;
    return ast;
  }

  render() {
    if (this.state.failed) {
      return this.props.fallback;
    }

    const ast = this.getAst(this.props.xml);

    if (!ast) {
      return this.props.fallback;
    }

    return <SvgAst ast={ast} override={{ width: this.props.width, height: this.props.height }} />;
  }
}
