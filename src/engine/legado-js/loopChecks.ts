import { parse, type CallExpression, type Node, type Statement } from 'acorn';

// 缓存的 jsLib 函数会跨轮次复用。每次执行都通过当前轮注入的全局函数检查。
export const LOOP_CHECK_KEY = '__readFlowCheckLoop_9c41';

export const EVAL_CHECK_KEY = LOOP_CHECK_KEY + 'Eval';

const options = { ecmaVersion: 'latest', allowReturnOutsideFunction: true } as const;

function parseSource(code: string) {
  try {
    return { tree: parse(code, options), offset: 0 };
  } catch {
    // 和执行器的对象字面量、匿名函数表达式回退保持一致。
    return { tree: parse('(' + code + '\n)', options), offset: 1 };
  }
}

function isNode(value: unknown): value is Node {
  return (
    !!value && typeof value === 'object' && 'type' in value && 'start' in value && 'end' in value
  );
}

/** 在循环体入口和直接 eval 的参数处插入检查，保留调用方的词法作用域。 */
export function addLoopChecks(code: string): string {
  if (!/\b(?:for|while|do|eval)\b/.test(code)) return code;

  const { tree, offset } = parseSource(code);
  const pending: Node[] = [tree];
  const inserts: { at: number; text: string }[] = [];
  const check = LOOP_CHECK_KEY + '();';
  while (pending.length) {
    const node = pending.pop()!;
    switch (node.type) {
      case 'CallExpression': {
        const call = node as CallExpression;
        const { callee, optional } = call;
        const first = call.arguments[0];
        if (optional || callee.type !== 'Identifier' || callee.name !== 'eval' || !first) break;

        // enter(eval)(eval(guard.source()((code)), ...))。先取原生 eval，再在实参求值前
        // 恢复间接调用的包装。外层以标识符开头，避免行首 eval 被自动分号插入规则合并。
        const close = call.end - 1 - offset;
        inserts.push({ at: call.start - offset, text: ' ' + EVAL_CHECK_KEY + '.enter(eval)(' });
        if (first.type === 'SpreadElement') {
          // 展开项可能为空，完整求值后才能确定第一个实参。
          inserts.push({ at: first.start - offset, text: '...' + EVAL_CHECK_KEY + '.args()([' });
          inserts.push({ at: close, text: '])' });
        } else {
          inserts.push({ at: first.start - offset, text: EVAL_CHECK_KEY + '.source()((' });
          inserts.push({ at: first.end - offset, text: '))' });
        }
        inserts.push({ at: close, text: ')' });
        break;
      }
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement': {
        const { body } = node as Node & { body: Statement };
        if (body.type === 'BlockStatement') {
          inserts.push({ at: body.start + 1 - offset, text: check });
        } else {
          inserts.push({ at: body.start - offset, text: '{' + check });
          inserts.push({ at: body.end - offset, text: '}' });
        }
        break;
      }
    }
    for (const child of Object.values(node)) {
      if (Array.isArray(child)) {
        for (const item of child) if (isNode(item)) pending.push(item);
      } else if (isNode(child)) {
        pending.push(child);
      }
    }
  }
  if (!inserts.length) return code;

  const pieces: string[] = [];
  let start = 0;
  for (const { at, text } of inserts.sort((a, b) => a.at - b.at)) {
    pieces.push(code.slice(start, at), text);
    start = at;
  }
  pieces.push(code.slice(start));
  return pieces.join('');
}
