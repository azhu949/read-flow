/**
 * 书源写操作串行队列。
 *
 * 书源导入、订阅刷新、规则保存、批量启停与分组操作都会读写 book_sources，
 * 共用同一个 SQLite 连接时并发读改写会互相覆盖，事务也会交错；这里用模块级
 * Promise 链保证书源写操作一次只执行一个。
 */
let bookSourceWriteChain: Promise<void> = Promise.resolve();

export function enqueueBookSourceWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = bookSourceWriteChain.then(task);
  bookSourceWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
