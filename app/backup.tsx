import * as DocumentPicker from 'expo-document-picker';
import { useFocusEffect, useRouter } from 'expo-router';
import * as Sharing from 'expo-sharing';
import {
  ChevronLeft,
  Cloud,
  Download,
  FileText,
  HardDrive,
  LibraryBig,
  Upload,
  X,
} from 'lucide-react-native';
import { useCallback, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { MessageDialog } from '@/components/ui/MessageDialog';
import { Screen } from '@/components/ui/Screen';
import {
  createBackupFile,
  deleteBackupFile,
  listBackupFiles,
  readBackupFile,
  restoreBackupBytes,
  type LocalBackupFile,
  type RestoreResult,
} from '@/services/backup';
import {
  MAX_BOOK_LIST_BYTES,
  MAX_IMPORT_BOOKS,
  MAX_IMPORT_SEARCH_SOURCES,
  exportBookListFile,
  importBookList,
  readBookListFile,
  type BookListItem,
  type ImportBookListResult,
} from '@/services/bookList';
import { clearCachedChapterCacheLimit, loadChapterCacheLimit } from '@/services/chapterCacheLimit';
import { clearCachedNetworkSettings, loadNetworkSettings } from '@/services/networkSettings';
import {
  cancelPendingPreferenceSaves,
  loadBookshelfPreferences,
  loadReaderSettings,
} from '@/services/preferences';
import { clearRssArticleVariablesCache } from '@/services/rssSession';
import {
  clearCachedStartupSettings,
  loadStartupSettings,
  resolveStartupShelfSortKey,
} from '@/services/startupSettings';
import {
  downloadWebDavBackup,
  isWebDavConfigured,
  listWebDavBackups,
  loadWebDavConfig,
  uploadBackupToWebDav,
  type WebDavBackupEntry,
} from '@/services/webdav';
import { BOOKSHELF_GROUP_ALL, useBookshelfStore } from '@/stores/bookshelfStore';
import { useBookshelfUpdateStore } from '@/stores/bookshelfUpdateStore';
import { useDictRulesStore } from '@/stores/dictRulesStore';
import { useHighlightTagRulesStore } from '@/stores/highlightTagRulesStore';
import { useNetworkSettingsStore } from '@/stores/networkSettingsStore';
import { useReaderSettingsStore } from '@/stores/readerSettingsStore';
import { useReplaceRulesStore } from '@/stores/replaceRulesStore';
import { useRssSourcesStore } from '@/stores/rssSourcesStore';
import { useTxtTocRulesStore } from '@/stores/txtTocRulesStore';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

type BusyState =
  'backup' | 'restore' | 'upload' | 'webdav-list' | 'export-list' | 'import-list' | null;

const RESTORE_NOTICE =
  '会先自动导出一份当前数据，然后覆盖书架中的在线书、书源与规则；本地导入的 TXT / EPUB 书籍与原文件保留。';

function formatSize(size: number | null): string {
  if (size === null) {
    return '';
  }

  if (size < 1024) {
    return `${size} B`;
  }

  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }

  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function formatBackupTime(fileName: string): string {
  const match = /^readflow-backup-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-\d+)?\.zip$/.exec(
    fileName,
  );

  if (!match) {
    return fileName;
  }

  return `${match[1]}-${match[2]}-${match[3]} ${match[4]}:${match[5]}:${match[6]}`;
}

function formatRestoreResult(result: RestoreResult, safetyFileName: string): string {
  const lines = [
    `书架：新增 ${result.booksCreated} 本，更新 ${result.booksUpdated} 本`,
    result.localBooksSkipped > 0
      ? `本地书：跳过备份里的 ${result.localBooksSkipped} 条记录（原文件需另行导入）`
      : '',
    `书源：${result.sources} 个`,
    `书架分组：${result.groups} 个`,
    `书签：${result.bookmarks} 条`,
    `阅读记录：${result.readRecords} 条`,
    `替换规则：${result.replaceRules} 条`,
    `TXT 目录规则：${result.txtTocRules} 条`,
    `词典规则：${result.dictRules} 条`,
    `高亮标签规则：${result.highlightTagRules} 条`,
    `订阅源：${result.rssSources} 个`,
    `文章收藏：${result.rssFavorites} 篇`,
    `划线：${result.highlights} 条`,
    `设置项：${result.settings} 项`,
    '',
    `恢复前已自动备份：${safetyFileName}`,
    '阅读设置、主题、书架偏好与网络设置已随恢复同步。',
  ];

  if (result.warnings.length > 0) {
    lines.push('', '未完成的部分：', ...result.warnings);
  }

  return lines.join('\n');
}

function formatImportResult(result: ImportBookListResult): string {
  const processed = result.items.length;
  const summary = result.canceled
    ? `书单共 ${result.total} 本，已取消：已处理 ${processed} 本（新增 ${result.added} 本，已存在 ${result.existed} 本，未找到 ${result.notFound} 本，失败 ${result.failed} 本），未处理 ${Math.max(result.total - processed, 0)} 本。`
    : `书单共 ${result.total} 本：新增 ${result.added} 本，已存在 ${result.existed} 本，未找到 ${result.notFound} 本，失败 ${result.failed} 本。`;
  const lines = [summary];
  const problems = result.items.filter(
    (item) => item.outcome === 'not_found' || item.outcome === 'failed',
  );

  if (problems.length > 0) {
    lines.push('', '未找到或失败的书籍：');

    problems.slice(0, 30).forEach((item) => {
      const author = item.author ? `（${item.author}）` : '';
      lines.push(`《${item.name}》${author}：${item.detail ?? '未能加入书架'}`);
    });

    if (problems.length > 30) {
      lines.push(`……另有 ${problems.length - 30} 本未列出`);
    }
  }

  lines.push(
    '',
    '书单不含书源地址，在线书已按当前启用的书源重新加入，章节目录可在书籍详情页更新；本地 TXT / EPUB 与 RSS 书无法仅凭书单恢复。',
  );

  return lines.join('\n');
}

async function refreshRuleStores(): Promise<void> {
  cancelPendingPreferenceSaves();
  // 网络设置与正文缓存上限以内存副本参与请求与写入，恢复后必须丢弃，否则新配置要等重启才生效
  clearCachedNetworkSettings();
  clearCachedChapterCacheLimit();
  clearCachedStartupSettings();
  clearRssArticleVariablesCache();
  useReplaceRulesStore.setState({ loaded: false });
  useTxtTocRulesStore.setState({ loaded: false });
  useDictRulesStore.setState({ loaded: false });
  useHighlightTagRulesStore.setState({ loaded: false });
  useRssSourcesStore.setState({ loaded: false });
  useNetworkSettingsStore.setState({ loaded: false });

  const [readerSettings, shelfPreferences, networkSettings, startupSettings] = await Promise.all([
    loadReaderSettings(),
    loadBookshelfPreferences(),
    loadNetworkSettings(),
    loadStartupSettings(),
    loadChapterCacheLimit(),
  ]);

  await Promise.all([
    useReplaceRulesStore.getState().load(),
    useTxtTocRulesStore.getState().load(),
    useDictRulesStore.getState().load(),
    useHighlightTagRulesStore.getState().load(),
    useRssSourcesStore.getState().load(),
  ]);

  if (readerSettings) {
    useReaderSettingsStore.setState(readerSettings);
  }

  useNetworkSettingsStore.setState({ settings: networkSettings, loaded: true });

  useBookshelfStore.setState({
    ...(shelfPreferences ?? {}),
    sortKey: resolveStartupShelfSortKey(shelfPreferences, startupSettings),
    sortCustomized: shelfPreferences?.sortCustomized ?? false,
  });

  // 恢复会重建分组并生成新 ID，重置依赖旧 ID 的会话级筛选
  useBookshelfStore.setState({ activeGroupId: BOOKSHELF_GROUP_ALL, keyword: '' });
}

/**
 * 备份与恢复。
 *
 * 本地备份生成 Legado 兼容 zip，既能给自己恢复，也能直接交给安卓端；
 * 恢复前总是先自动备份当前数据，避免覆盖后无法回退。
 */
export default function BackupScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [busy, setBusy] = useState<BusyState>(null);
  const [webdavConfigured, setWebdavConfigured] = useState(false);
  const [webdavListOpen, setWebdavListOpen] = useState(false);
  const [webdavEntries, setWebdavEntries] = useState<WebDavBackupEntry[]>([]);
  const [localBackups, setLocalBackups] = useState<LocalBackupFile[]>([]);
  const [selectedBackup, setSelectedBackup] = useState<LocalBackupFile | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [resultTitle, setResultTitle] = useState('恢复完成');
  const [resultMessage, setResultMessage] = useState('');
  const [importProgress, setImportProgress] = useState<{
    done: number;
    total: number;
    title: string;
  } | null>(null);
  const [importCanceling, setImportCanceling] = useState(false);
  const importControllerRef = useRef<AbortController | null>(null);
  const screenActiveRef = useRef(true);

  const refreshLocalBackups = useCallback(async () => {
    try {
      setLocalBackups(await listBackupFiles());
    } catch {
      setLocalBackups([]);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let active = true;

      screenActiveRef.current = true;
      void refreshLocalBackups();

      loadWebDavConfig()
        .then((config) => {
          if (active) {
            setWebdavConfigured(isWebDavConfigured(config));
          }
        })
        .catch(() => {
          if (active) {
            setWebdavConfigured(false);
          }
        });

      return () => {
        active = false;
        screenActiveRef.current = false;
        importControllerRef.current?.abort();
      };
    }, [refreshLocalBackups]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  const runRestore = useCallback(
    async (loadBytes: () => Promise<Uint8Array>, preserveUri?: string) => {
      if (busy) {
        return;
      }

      setBusy('restore');

      try {
        const bytes = await loadBytes();
        const safety = await createBackupFile({ preserveUri });
        cancelPendingPreferenceSaves();
        const result = await restoreBackupBytes(bytes);

        try {
          await refreshRuleStores();
        } catch {
          // 数据已写入数据库，规则 store 刷新失败不影响恢复结果；重新进入页面会再次读取
        }

        setResultTitle('恢复完成');
        setResultMessage(formatRestoreResult(result, safety.fileName));
        setResultOpen(true);
      } catch (error) {
        Alert.alert('恢复失败', getErrorMessage(error));
      } finally {
        setBusy(null);
        void refreshLocalBackups();
      }
    },
    [busy, refreshLocalBackups],
  );

  const handleBackup = useCallback(async () => {
    if (busy) {
      return;
    }

    setBusy('backup');

    try {
      const backup = await createBackupFile();
      const available = await Sharing.isAvailableAsync();
      const warningText = backup.warnings.join('\n');
      const share = async () => {
        try {
          if (!available) {
            Alert.alert(
              '备份已生成',
              `已保存为 ${backup.fileName}。当前设备不支持系统分享，可通过文件应用从应用文档目录取出。${
                warningText ? `\n\n${warningText}` : ''
              }`,
            );
            return;
          }

          await Sharing.shareAsync(backup.uri, {
            mimeType: 'application/zip',
            dialogTitle: '备份文件',
          });
        } catch (error) {
          Alert.alert('备份失败', getErrorMessage(error));
        }
      };

      if (backup.warnings.length > 0) {
        Alert.alert('部分内容未写入备份', `${warningText}\n\n备份已生成，是否继续分享？`, [
          { text: '取消', style: 'cancel' },
          { text: '继续分享', onPress: () => void share() },
        ]);
        return;
      }

      await share();
    } catch (error) {
      Alert.alert('备份失败', getErrorMessage(error));
    } finally {
      setBusy(null);
      void refreshLocalBackups();
    }
  }, [busy, refreshLocalBackups]);

  const handlePickBackup = useCallback(async () => {
    if (busy) {
      return;
    }

    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled) {
        return;
      }

      const asset = picked.assets?.[0];

      if (!asset) {
        return;
      }

      if (!asset.name.toLowerCase().endsWith('.zip')) {
        Alert.alert(
          '不支持的格式',
          '请选择备份 zip 文件：本应用导出的 readflow-backup-*.zip，或 Legado 的 backupYYYY-MM-DD.zip。',
        );
        return;
      }

      Alert.alert('恢复备份', `将从「${asset.name}」恢复。\n\n${RESTORE_NOTICE}`, [
        { text: '取消', style: 'cancel' },
        {
          text: '开始恢复',
          style: 'destructive',
          onPress: () => void runRestore(() => readBackupFile(asset.uri)),
        },
      ]);
    } catch (error) {
      Alert.alert('选择文件失败', getErrorMessage(error));
    }
  }, [busy, runRestore]);

  const runImportBookList = useCallback(
    async (items: BookListItem[]) => {
      if (busy) {
        return;
      }

      const controller = new AbortController();
      importControllerRef.current = controller;
      setImportCanceling(false);
      setBusy('import-list');
      setImportProgress({
        done: 0,
        total: items.length,
        title: items[0]?.name ?? '',
      });

      try {
        const result = await importBookList(items, {
          signal: controller.signal,
          shouldCancel: () => controller.signal.aborted,
          onProgress: (done, total, current) => {
            if (!controller.signal.aborted) {
              setImportProgress({ done, total, title: current.name });
            }
          },
        });

        if (result.added > 0) {
          useBookshelfUpdateStore.getState().bumpRefreshTick();
        }

        if (!screenActiveRef.current) {
          return;
        }

        setResultTitle(result.canceled ? '书单导入已取消' : '书单导入完成');
        setResultMessage(formatImportResult(result));
        setResultOpen(true);
      } catch (error) {
        if (screenActiveRef.current) {
          Alert.alert('导入书单失败', getErrorMessage(error));
        }
      } finally {
        if (importControllerRef.current === controller) {
          importControllerRef.current = null;
        }
        setImportCanceling(false);
        setBusy(null);
        setImportProgress(null);
      }
    },
    [busy],
  );

  const handleExportBookList = useCallback(async () => {
    if (busy) {
      return;
    }

    setBusy('export-list');

    try {
      const exported = await exportBookListFile();
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert(
          '书单已生成',
          `已生成 ${exported.fileName}（${exported.count} 本）。当前设备不支持系统分享。`,
        );
        return;
      }

      await Sharing.shareAsync(exported.uri, {
        mimeType: exported.mimeType,
        dialogTitle: '导出书单',
      });
    } catch (error) {
      Alert.alert('导出书单失败', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }, [busy]);

  const handlePickBookList = useCallback(async () => {
    if (busy) {
      return;
    }

    try {
      const picked = await DocumentPicker.getDocumentAsync({
        type: '*/*',
        copyToCacheDirectory: true,
        multiple: false,
      });

      if (picked.canceled) {
        return;
      }

      const asset = picked.assets?.[0];

      if (!asset) {
        return;
      }

      if (!asset.name.toLowerCase().endsWith('.json')) {
        Alert.alert('不支持的格式', '请选择 JSON 书单文件，例如 Legado 导出的 books.json。');
        return;
      }

      if (typeof asset.size === 'number' && asset.size > MAX_BOOK_LIST_BYTES) {
        Alert.alert('读取书单失败', '书单文件过大，请精简后再导入');
        return;
      }

      let items: BookListItem[];

      try {
        items = await readBookListFile(asset.uri);
      } catch (readError) {
        Alert.alert('读取书单失败', getErrorMessage(readError));
        return;
      }

      Alert.alert(
        '导入书单',
        `将从「${asset.name}」导入 ${items.length} 本书。\n\n会逐本用已启用的书源按书名、作者搜索并加入书架；每本最多使用 ${MAX_IMPORT_SEARCH_SOURCES} 个搜索书源，单次最多导入 ${MAX_IMPORT_BOOKS} 本，导入过程中可随时取消。已有同名同作者的书籍跳过；本地书与 RSS 书无法仅凭书单恢复。`,
        [
          { text: '取消', style: 'cancel' },
          { text: '开始导入', onPress: () => void runImportBookList(items) },
        ],
      );
    } catch (error) {
      Alert.alert('选择文件失败', getErrorMessage(error));
    }
  }, [busy, runImportBookList]);

  const handleOpenWebDavList = useCallback(async () => {
    if (busy) {
      return;
    }

    setBusy('webdav-list');

    try {
      const config = await loadWebDavConfig();

      if (!isWebDavConfigured(config)) {
        Alert.alert('还没有配置 WebDAV', '请先在「WebDAV 设置」里填写服务器地址和账号。', [
          { text: '取消', style: 'cancel' },
          { text: '去设置', onPress: () => router.push('/webdav') },
        ]);
        return;
      }

      const entries = await listWebDavBackups();
      setWebdavEntries(entries);
      setWebdavListOpen(true);
    } catch (error) {
      Alert.alert('读取备份列表失败', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  }, [busy, router]);

  const handleUpload = useCallback(async () => {
    if (busy) {
      return;
    }

    setBusy('upload');

    try {
      const config = await loadWebDavConfig();

      if (!isWebDavConfigured(config)) {
        Alert.alert('还没有配置 WebDAV', '请先在「WebDAV 设置」里填写服务器地址和账号。', [
          { text: '取消', style: 'cancel' },
          { text: '去设置', onPress: () => router.push('/webdav') },
        ]);
        return;
      }

      const backup = await createBackupFile();

      await uploadBackupToWebDav(backup);
      Alert.alert(
        '上传完成',
        [`${backup.fileName} 已保存到 WebDAV。`, ...backup.warnings].join('\n'),
      );
    } catch (error) {
      Alert.alert('上传失败', getErrorMessage(error));
    } finally {
      setBusy(null);
      void refreshLocalBackups();
    }
  }, [busy, router, refreshLocalBackups]);

  const handleRestoreFromWebDav = useCallback(
    (fileName: string) => {
      setWebdavListOpen(false);

      Alert.alert('从 WebDAV 恢复', `将下载「${fileName}」并恢复。\n\n${RESTORE_NOTICE}`, [
        { text: '取消', style: 'cancel' },
        {
          text: '开始恢复',
          style: 'destructive',
          onPress: () =>
            void runRestore(async () => readBackupFile(await downloadWebDavBackup(fileName))),
        },
      ]);
    },
    [runRestore],
  );

  const handleRestoreLocalBackup = useCallback(
    (item: LocalBackupFile) => {
      setSelectedBackup(null);

      Alert.alert('恢复备份', `将从「${item.fileName}」恢复。\n\n${RESTORE_NOTICE}`, [
        { text: '取消', style: 'cancel' },
        {
          text: '开始恢复',
          style: 'destructive',
          onPress: () => void runRestore(() => readBackupFile(item.uri), item.uri),
        },
      ]);
    },
    [runRestore],
  );

  const handleShareLocalBackup = useCallback(async (item: LocalBackupFile) => {
    setSelectedBackup(null);

    try {
      const available = await Sharing.isAvailableAsync();

      if (!available) {
        Alert.alert('无法分享', '当前设备不支持系统分享。');
        return;
      }

      await Sharing.shareAsync(item.uri, {
        mimeType: 'application/zip',
        dialogTitle: '备份文件',
      });
    } catch (error) {
      Alert.alert('分享失败', getErrorMessage(error));
    }
  }, []);

  const handleDeleteLocalBackup = useCallback(
    (item: LocalBackupFile) => {
      setSelectedBackup(null);

      Alert.alert('删除本地备份', `将删除「${item.fileName}」，删除后无法恢复。`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await deleteBackupFile(item.uri);
                await refreshLocalBackups();
              } catch (error) {
                Alert.alert('删除失败', getErrorMessage(error));
              }
            })();
          },
        },
      ]);
    },
    [refreshLocalBackups],
  );

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">备份与恢复</AppText>

        <View style={styles.headerSide} />
      </View>

      <View style={{ marginTop: theme.spacing.md }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          本地备份
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={HardDrive}
            title={busy === 'backup' ? '正在生成备份' : '立即备份'}
            subtitle="书架、书源、规则、阅读设置与划线打包成 Legado 兼容 zip"
            trailing={busy === 'backup' ? '处理中' : undefined}
            showDivider
            onPress={busy ? undefined : () => void handleBackup()}
          />

          <ListRow
            icon={FileText}
            title="从本地文件恢复"
            subtitle="选择本应用或 Legado 导出的备份 zip"
            showDivider
            onPress={busy ? undefined : () => void handlePickBackup()}
          />

          <ListRow
            icon={Download}
            title="导入安卓备份"
            subtitle="兼容 Legado 的 bookshelf / bookSource / 规则备份"
            showDivider
            onPress={busy ? undefined : () => void handlePickBackup()}
          />

          <ListRow
            icon={FileText}
            title={busy === 'export-list' ? '正在导出书单' : '导出书单'}
            subtitle="导出为 Legado 兼容的 books.json（书名、作者、简介）"
            trailing={busy === 'export-list' ? '处理中' : undefined}
            showDivider
            onPress={busy ? undefined : () => void handleExportBookList()}
          />

          <ListRow
            icon={LibraryBig}
            title={busy === 'import-list' ? '正在导入书单' : '导入书单'}
            subtitle="选择 JSON 书单，逐本用启用书源搜索并加入书架"
            trailing={busy === 'import-list' ? '搜索中' : undefined}
            onPress={busy ? undefined : () => void handlePickBookList()}
          />
        </Card>

        {localBackups.length > 0 ? (
          <>
            <AppText
              variant="footnote"
              color="secondaryLabel"
              style={{
                marginTop: theme.spacing.md,
                marginBottom: theme.spacing.sm,
                marginLeft: theme.spacing.xs,
              }}
            >
              本地备份文件
            </AppText>

            <Card padded={false}>
              {localBackups.map((item, index) => (
                <ListRow
                  key={item.uri}
                  icon={FileText}
                  title={formatBackupTime(item.fileName)}
                  subtitle={[formatSize(item.size), item.fileName].filter(Boolean).join(' · ')}
                  showDivider={index < localBackups.length - 1}
                  onPress={busy ? undefined : () => setSelectedBackup(item)}
                />
              ))}
            </Card>
          </>
        ) : null}

        {busy === 'import-list' && importProgress ? (
          <View
            style={[
              styles.progressBanner,
              {
                backgroundColor: theme.colors.accentSoft,
                borderRadius: theme.radius.sm,
                paddingHorizontal: theme.spacing.md,
                paddingVertical: theme.spacing.sm,
                marginTop: theme.spacing.md,
              },
            ]}
          >
            <ActivityIndicator size="small" color={theme.colors.accent} />
            <AppText variant="footnote" color="accent" numberOfLines={1} style={{ flex: 1 }}>
              {`正在搜索 ${Math.min(importProgress.done + 1, importProgress.total)}/${importProgress.total}：${importProgress.title}`}
            </AppText>
            <Pressable
              onPress={() => {
                if (!importCanceling && importControllerRef.current) {
                  setImportCanceling(true);
                  importControllerRef.current.abort();
                }
              }}
              disabled={importCanceling}
              accessibilityRole="button"
              accessibilityLabel="取消导入书单"
              accessibilityState={{ disabled: importCanceling }}
              style={({ pressed }) => ({
                paddingHorizontal: theme.spacing.sm,
                paddingVertical: theme.spacing.xs,
                borderRadius: theme.radius.sm,
                backgroundColor: theme.colors.surface,
                opacity: importCanceling ? 0.5 : pressed ? 0.75 : 1,
              })}
            >
              <AppText variant="footnote" color="accent">
                {importCanceling ? '取消中' : '取消'}
              </AppText>
            </Pressable>
          </View>
        ) : null}

        <AppText
          variant="caption1"
          color="tertiaryLabel"
          style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
        >
          本地导入的 TXT / EPUB
          原文件不会进入备份包；恢复时也不会删除这些书籍与文件。本地备份保存在应用文档目录，仅保留最近
          10 份。书单只包含书名、作者与简介，不含书源地址与本地文件。
        </AppText>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          WebDAV
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Cloud}
            title="WebDAV 设置"
            subtitle="服务器地址、账号与远程目录"
            trailing={webdavConfigured ? '已配置' : '未配置'}
            showDivider
            onPress={() => router.push('/webdav')}
          />

          <ListRow
            icon={Upload}
            title={busy === 'upload' ? '正在上传备份' : '上传最新备份'}
            subtitle="生成当前备份并保存到远程目录"
            trailing={busy === 'upload' ? '上传中' : undefined}
            showDivider
            onPress={busy ? undefined : () => void handleUpload()}
          />

          <ListRow
            icon={Download}
            title={busy === 'webdav-list' ? '正在读取远程列表' : '从 WebDAV 恢复'}
            subtitle="选择远程 zip 下载并恢复"
            trailing={busy === 'webdav-list' ? '读取中' : undefined}
            onPress={busy ? undefined : () => void handleOpenWebDavList()}
          />
        </Card>

        <AppText
          variant="caption1"
          color="tertiaryLabel"
          style={{ marginTop: theme.spacing.sm, marginHorizontal: theme.spacing.xs }}
        >
          支持坚果云、Nextcloud、群晖等标准 WebDAV 服务；账号密码只保存在本机，不会写进备份包。
        </AppText>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          恢复说明
        </AppText>

        <Card>
          <AppText variant="footnote" color="secondaryLabel">
            恢复前会自动导出一份当前数据作为安全备份。恢复会替换书架中的在线书与 RSS
            书、书源、规则与订阅，不影响本地导入的书籍文件；在线书的章节目录需要回到书籍详情页重新更新目录，RSS
            书可在书籍详情页同步订阅源目录，仍匹配的 RSS
            书会保留已有章节。阅读设置、主题与书架偏好已随恢复同步；导入字体如果原文件已不在本机，需要重新导入。
          </AppText>
        </Card>
      </View>

      <Modal
        visible={webdavListOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setWebdavListOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: theme.colors.surface,
                borderRadius: theme.radius.card,
                padding: theme.layout.cardPadding,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <AppText variant="headline">WebDAV 备份</AppText>

              <Pressable
                onPress={() => setWebdavListOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭"
                hitSlop={8}
              >
                <X size={18} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              </Pressable>
            </View>

            {webdavEntries.length === 0 ? (
              <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: 16 }}>
                远程目录里没有找到 zip 备份。
              </AppText>
            ) : (
              <ScrollView style={{ maxHeight: 420, marginTop: theme.spacing.sm }}>
                {webdavEntries.map((entry, index) => (
                  <Pressable
                    key={entry.fileName}
                    onPress={() => handleRestoreFromWebDav(entry.fileName)}
                    style={({ pressed }) => [
                      styles.remoteRow,
                      {
                        paddingVertical: theme.spacing.md,
                        borderTopWidth: index === 0 ? 0 : theme.layout.hairline,
                        borderTopColor: theme.colors.separator,
                        opacity: pressed ? 0.55 : 1,
                      },
                    ]}
                  >
                    <View style={{ flex: 1 }}>
                      <AppText variant="body" numberOfLines={1}>
                        {entry.fileName}
                      </AppText>

                      <AppText variant="caption1" color="secondaryLabel" style={{ marginTop: 2 }}>
                        {[formatSize(entry.size), entry.modifiedAt].filter(Boolean).join(' · ')}
                      </AppText>
                    </View>
                  </Pressable>
                ))}
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      <Modal
        visible={selectedBackup !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedBackup(null)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: theme.colors.surface,
                borderRadius: theme.radius.card,
                padding: theme.layout.cardPadding,
              },
            ]}
          >
            <View style={styles.modalHeader}>
              <AppText variant="headline">本地备份</AppText>

              <Pressable
                onPress={() => setSelectedBackup(null)}
                accessibilityRole="button"
                accessibilityLabel="关闭"
                hitSlop={8}
              >
                <X size={18} strokeWidth={2.2} color={theme.colors.tertiaryLabel} />
              </Pressable>
            </View>

            {selectedBackup ? (
              <>
                <AppText
                  variant="footnote"
                  color="secondaryLabel"
                  style={{ marginTop: theme.spacing.md }}
                >
                  {[selectedBackup.fileName, formatSize(selectedBackup.size)]
                    .filter(Boolean)
                    .join(' · ')}
                </AppText>

                <View
                  style={[
                    styles.localActions,
                    { marginTop: theme.spacing.md, gap: theme.spacing.sm },
                  ]}
                >
                  <AppButton
                    label="恢复"
                    disabled={busy !== null}
                    onPress={() => handleRestoreLocalBackup(selectedBackup)}
                  />
                  <AppButton
                    label="分享"
                    variant="secondary"
                    disabled={busy !== null}
                    onPress={() => void handleShareLocalBackup(selectedBackup)}
                  />
                  <AppButton
                    label="删除"
                    variant="danger"
                    disabled={busy !== null}
                    onPress={() => handleDeleteLocalBackup(selectedBackup)}
                  />
                </View>
              </>
            ) : null}
          </View>
        </View>
      </Modal>

      <MessageDialog
        visible={resultOpen}
        title={resultTitle}
        message={resultMessage}
        onClose={() => setResultOpen(false)}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerSide: {
    width: 96,
    flexDirection: 'row',
    alignItems: 'center',
  },
  progressBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 520,
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  remoteRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  localActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
});
