import * as Application from 'expo-application';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';

import { createRepositories, getDatabase } from '@/database';
import { loadChapterCacheLimit } from '@/services/chapterCacheLimit';
import { loadNetworkSettings } from '@/services/networkSettings';
import { loadReaderSettings } from '@/services/preferences';
import { getStorageOverview } from '@/services/storage';
import { getErrorMessage } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';
import { readRuntimeLogs } from '@/utils/logger';

/**
 * 诊断报告。
 *
 * 汇总最近运行日志、应用与系统信息、数据库表行数、存储概览与设置摘要，
 * 导出为文本文件并通过系统分享；不写入 Cookie、密码、书源规则正文与请求明细。
 */

export type DiagnosticExportResult = 'shared' | 'unavailable';

function padNumber(value: number): string {
  return `${value}`.padStart(2, '0');
}

function formatDateTime(date: Date): string {
  return `${date.getFullYear()}-${padNumber(date.getMonth() + 1)}-${padNumber(date.getDate())} ${padNumber(
    date.getHours(),
  )}:${padNumber(date.getMinutes())}:${padNumber(date.getSeconds())}`;
}

async function appendStorageSection(lines: string[]): Promise<void> {
  lines.push('[存储概览]');

  try {
    const overview = await getStorageOverview();

    lines.push(`应用已用空间: ${formatFileSize(overview.totalBytes)}`);
    lines.push(`数据库: ${formatFileSize(overview.database.bytes)}`);
    lines.push(
      `可清理正文缓存（在线书）: ${overview.chapterCache.chapters} 章 / ${overview.chapterCache.books} 本 / ${formatFileSize(overview.chapterCache.bytes)}`,
    );
    lines.push(
      `导入书正文: ${overview.chapterCache.localChapters} 章 / ${overview.chapterCache.localBooks} 本 / ${formatFileSize(overview.chapterCache.localBytes)}`,
    );

    overview.files.forEach((group) => {
      lines.push(`${group.label}: ${group.count} 项 / ${formatFileSize(group.bytes)}`);
    });

    lines.push(`网页缓存: ${formatFileSize(overview.webCacheBytes)}`);
    lines.push('数据表行数:');

    overview.database.tables.forEach((table) => {
      lines.push(`  ${table.label}(${table.name}): ${table.rows}`);
    });
  } catch (error) {
    lines.push(`存储概览读取失败: ${getErrorMessage(error)}`);
  }

  lines.push('');
}

async function appendSettingsSection(lines: string[]): Promise<void> {
  lines.push('[设置摘要]');

  try {
    const [networkSettings, readerSettings, chapterCacheLimit] = await Promise.all([
      loadNetworkSettings(),
      loadReaderSettings(),
      loadChapterCacheLimit(),
    ]);

    lines.push(
      `网络: 请求超时 ${networkSettings.requestTimeoutSeconds} 秒，搜索并发 ${networkSettings.searchConcurrency}，自定义 UA ${networkSettings.userAgent.trim() ? '是' : '否'}`,
    );
    lines.push(
      `正文缓存上限: ${chapterCacheLimit > 0 ? formatFileSize(chapterCacheLimit) : '不限'}`,
    );

    if (readerSettings) {
      lines.push(
        `阅读: 翻页模式 ${readerSettings.mode}，字号 ${readerSettings.fontSize}pt，行距 ${readerSettings.lineHeight}，主题 ${readerSettings.theme}，中文排版 ${readerSettings.chineseTypography ? '开' : '关'}，按页朗读 ${readerSettings.readAloudByPage ? '开' : '关'}`,
      );
      lines.push(
        `自动缓存: ${readerSettings.autoCacheEnabled ? '开' : '关'}，后续预读 ${readerSettings.autoCacheCount} 章，前向预读 ${readerSettings.autoCachePreviousCount} 章`,
      );
    } else {
      lines.push('阅读设置: 尚未保存（使用默认值）');
    }
  } catch (error) {
    lines.push(`设置摘要读取失败: ${getErrorMessage(error)}`);
  }

  try {
    const db = await getDatabase();
    const repositories = createRepositories(db);
    const settings = await repositories.settings.getAll();

    lines.push(`已保存设置项: ${settings.length} 项`);
  } catch (error) {
    lines.push(`设置项统计失败: ${getErrorMessage(error)}`);
  }

  lines.push('');
}

/** 生成诊断报告文本 */
export async function buildDiagnosticReport(): Promise<string> {
  const lines: string[] = [];

  lines.push('ReadFlow 诊断报告');
  lines.push(`生成时间: ${formatDateTime(new Date())}`);
  lines.push('');

  lines.push('[应用]');
  lines.push(
    `应用版本: ${Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? '未知'}`,
  );
  lines.push(`构建号: ${Application.nativeBuildVersion ?? '未知'}`);
  lines.push(`应用标识: ${Application.applicationId ?? '未知'}`);
  lines.push(`运行模式: ${__DEV__ ? '开发' : '生产'}`);
  lines.push('');

  lines.push('[设备与系统]');
  lines.push(`平台: ${Platform.OS} ${String(Platform.Version)}`);
  lines.push(`系统: ${`${Device.osName ?? '未知'} ${Device.osVersion ?? ''}`.trim()}`);
  lines.push(`机型: ${Device.modelName ?? '未知'}`);
  lines.push(`CPU 架构: ${Device.supportedCpuArchitectures?.join(', ') || '未知'}`);
  lines.push('');

  await appendStorageSection(lines);
  await appendSettingsSection(lines);

  const logs = await readRuntimeLogs();

  lines.push('[最近运行日志]');
  lines.push(`行数: ${logs.entries.length}，占用: ${formatFileSize(logs.bytes)}`);
  lines.push('');
  lines.push(logs.text || '（暂无运行日志）');
  lines.push('');

  return lines.join('\n');
}

/** 导出诊断报告：写入缓存目录并调起系统分享 */
export async function exportDiagnosticReport(): Promise<DiagnosticExportResult> {
  const available = await Sharing.isAvailableAsync();

  if (!available) {
    return 'unavailable';
  }

  const report = await buildDiagnosticReport();
  const file = new File(Paths.cache, `readflow-diagnostics-${Date.now()}.txt`);

  file.create({ overwrite: true });
  await file.write(report);

  await Sharing.shareAsync(file.uri, {
    mimeType: 'text/plain',
    dialogTitle: '导出诊断报告',
  });

  return 'shared';
}
