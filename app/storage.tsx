import { useFocusEffect, useRouter } from 'expo-router';
import {
  BookOpen,
  ChevronLeft,
  Database,
  Download,
  Eraser,
  FileArchive,
  FileImage,
  Globe,
  Layers,
  Music,
  Trash2,
  Type,
  Wrench,
} from 'lucide-react-native';
import { useCallback, useRef, useState, type ComponentType, type Ref } from 'react';
import { Alert, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import RawWebView from 'react-native-webview';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { IconButton } from '@/components/ui/IconButton';
import { ListRow } from '@/components/ui/ListRow';
import { MessageDialog } from '@/components/ui/MessageDialog';
import { Screen } from '@/components/ui/Screen';
import {
  CHAPTER_CACHE_LIMIT_OPTIONS,
  DEFAULT_CHAPTER_CACHE_LIMIT_BYTES,
  enforceChapterCacheLimit,
  loadChapterCacheLimit,
  saveChapterCacheLimit,
} from '@/services/chapterCacheLimit';
import {
  clearChapterCache,
  clearOldBackups,
  clearSourceFileCache,
  clearTtsCache,
  clearWebCacheFiles,
  getStorageOverview,
  vacuumDatabase,
  type StorageOverview,
} from '@/services/storage';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';
import { formatFileSize } from '@/utils/format';

/**
 * 存储管理。
 *
 * 只做体积统计与清理，不提供任意目录浏览：
 * 导入的书籍与字体属于用户数据，需要在各自的页面里删除。
 */

type BusyKey = 'chapter' | 'tts' | 'sourceFiles' | 'backups' | 'web' | 'vacuum' | 'all' | null;

function describeSourceFileClear(result: ReturnType<typeof clearSourceFileCache>) {
  const cleared = result.removed > 0 || result.bytes > 0;
  const summary = cleared ? `书源文件缓存（释放 ${formatFileSize(result.bytes)}）` : '';
  const warning = [
    result.failed > 0 ? `书源文件缓存有 ${result.failed} 项处理失败，请稍后重试。` : '',
    result.invalidIndex ? '书源文件索引异常，未删除无法确认归属的文件。' : '',
  ].join('');

  return { summary, warning };
}

/** 默认上限在档位列表里的显示名，保证说明文字与上方 Chip 文案一致 */
const DEFAULT_CHAPTER_CACHE_LIMIT_LABEL =
  CHAPTER_CACHE_LIMIT_OPTIONS.find((option) => option.bytes === DEFAULT_CHAPTER_CACHE_LIMIT_BYTES)
    ?.label ?? formatFileSize(DEFAULT_CHAPTER_CACHE_LIMIT_BYTES);

interface StorageWebViewHandle {
  clearCache: (includeDiskFiles: boolean) => void;
}

interface StorageWebViewProps {
  ref?: Ref<StorageWebViewHandle>;
  source?: { html: string };
  style?: StyleProp<ViewStyle>;
  onLoadEnd?: () => void;
}

/**
 * Android 的 WebView 缓存位于应用私有数据目录，只能通过 clearCache 清理；
 * iOS 没有该接口，改为删除缓存目录。
 */
const WebView = RawWebView as unknown as ComponentType<StorageWebViewProps>;

/**
 * 让出一帧：先让忙碌状态渲染到界面，再执行会阻塞 JS 线程的文件遍历与删除。
 * 只等待微任务不足以让原生侧交付一次绘制。
 */
function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      setTimeout(resolve, 0);
    });
  });
}

export default function StorageScreen() {
  const theme = useAppTheme();
  const router = useRouter();

  const [overview, setOverview] = useState<StorageOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<BusyKey>(null);
  const [tablesOpen, setTablesOpen] = useState(false);
  const [cacheLimitBytes, setCacheLimitBytes] = useState(DEFAULT_CHAPTER_CACHE_LIMIT_BYTES);
  const [limitSaving, setLimitSaving] = useState(false);

  const webRef = useRef<StorageWebViewHandle | null>(null);
  /** Android 上 WebView 尚未就绪时的排队标记，由 onLoadEnd 补执行 */
  const pendingWebClearRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      setOverview(await getStorageOverview());
      setLoadError(null);
    } catch (error) {
      setLoadError(getErrorMessage(error));
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      loadChapterCacheLimit()
        .then((bytes) => setCacheLimitBytes(bytes))
        .catch(() => undefined);
    }, [refresh]),
  );

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/(tabs)/profile');
  };

  /** 请求 WebView 清理缓存；实例还没就绪时返回 false，由调用方排队 */
  const requestWebCacheClear = (): boolean => {
    const handle = webRef.current;

    if (!handle) {
      return false;
    }

    handle.clearCache(true);
    return true;
  };

  const clearWebCache = async (): Promise<{
    freed: number;
    requested: boolean;
    queued: boolean;
  }> => {
    const freed = await clearWebCacheFiles();

    if (Platform.OS !== 'android') {
      return { freed, requested: false, queued: false };
    }

    if (requestWebCacheClear()) {
      return { freed, requested: true, queued: false };
    }

    pendingWebClearRef.current = true;
    return { freed, requested: false, queued: true };
  };

  const handleSelectCacheLimit = (bytes: number) => {
    if (limitSaving || bytes === cacheLimitBytes) {
      return;
    }

    void (async () => {
      setLimitSaving(true);

      try {
        const saved = await saveChapterCacheLimit(bytes);
        setCacheLimitBytes(saved);

        const result = saved > 0 ? await enforceChapterCacheLimit() : null;
        await refresh();

        if (result && result.removedChapters > 0) {
          Alert.alert(
            '已保存',
            `已按新上限自动清理 ${result.removedChapters} 章在线书正文缓存，释放 ${formatFileSize(result.freedBytes)}。`,
          );
        }
      } catch (error) {
        Alert.alert('保存失败', getErrorMessage(error));
      } finally {
        setLimitSaving(false);
      }
    })();
  };

  const handleClearChapterCache = () => {
    if (!overview || busy) {
      return;
    }

    const { chapters, bytes } = overview.chapterCache;

    Alert.alert(
      '清理正文缓存',
      `将删除 ${chapters} 章在线书的已缓存正文（约 ${formatFileSize(bytes)}），下次阅读时重新下载；手动编辑过的章节会保留。导入的 TXT / EPUB 正文属于用户数据，RSS 文章正文在订阅源轮换后可能已无法重新获取，两者都不会被删除。\n\n书架、目录、阅读进度、书签与划线不受影响；当前打开的阅读页可能仍保留内存中的正文，重新进入后生效。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy('chapter');

              try {
                const removed = await clearChapterCache();
                await refresh();
                Alert.alert('已清理', `共清除 ${removed} 章正文缓存。`);
              } catch (error) {
                Alert.alert('清理失败', getErrorMessage(error));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  };

  const handleClearTtsCache = () => {
    if (!overview || busy) {
      return;
    }

    const tts = overview.files.find((group) => group.key === 'tts');

    Alert.alert(
      '清理 TTS 音频',
      `将删除 HTTP TTS 朗读缓存的 ${tts?.count ?? 0} 个音频文件（约 ${formatFileSize(tts?.bytes)}）。下一次朗读会重新请求接口生成音频。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            const freed = clearTtsCache();
            void refresh();

            Alert.alert(
              '已清理',
              freed > 0
                ? `已释放 ${formatFileSize(freed)}。`
                : '没有释放空间：可能没有音频缓存，或缓存文件正被占用。',
            );
          },
        },
      ],
    );
  };

  const handleClearSourceFileCache = () => {
    if (!sourceFiles || busy) {
      return;
    }

    Alert.alert(
      '清理书源文件缓存',
      `将删除书源脚本下载的缓存文件及其索引（共 ${sourceFiles.count} 个文件，约 ${formatFileSize(sourceFiles.bytes)}）。下次使用时可能需要重新下载。不会清理正文缓存或导入的书籍。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy('sourceFiles');

              try {
                await yieldToUi();
                const { summary, warning } = describeSourceFileClear(clearSourceFileCache());
                await refresh();

                if (!summary) {
                  Alert.alert(
                    warning ? '清理失败' : '无需清理',
                    warning || '没有可清理的书源文件缓存。',
                  );
                  return;
                }

                Alert.alert(warning ? '部分清理' : '已清理', `已清理${summary}。${warning}`);
              } catch (error) {
                Alert.alert('清理失败', getErrorMessage(error));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  };

  const handleClearOldBackups = () => {
    if (!overview || busy) {
      return;
    }

    const backups = overview.files.find((group) => group.key === 'backups');

    Alert.alert(
      '清理旧备份',
      `本地共有 ${backups?.count ?? 0} 份备份。将保留最新一份，其余全部删除，删除后无法恢复。\n\nWebDAV 上的备份不受影响。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            const result = clearOldBackups();
            void refresh();

            if (result.removed === 0) {
              Alert.alert(
                result.failed > 0 ? '清理失败' : '无需清理',
                result.failed > 0
                  ? `${result.failed} 份旧备份没能删除，可能正被系统占用，请稍后重试。`
                  : '本地只有一份备份，已经保留。',
              );
              return;
            }

            Alert.alert(
              '已清理',
              result.failed > 0
                ? `删除 ${result.removed} 份旧备份，释放 ${formatFileSize(result.bytes)}；另有 ${result.failed} 份没能删除。`
                : `删除 ${result.removed} 份旧备份，释放 ${formatFileSize(result.bytes)}。`,
            );
          },
        },
      ],
    );
  };

  const handleClearWebCache = () => {
    if (busy) {
      return;
    }

    Alert.alert(
      '清理网页缓存',
      '会清除内置浏览器的网络缓存：词典查询、RSS 文章与书源预览下次会重新加载页面。\n\n不影响书架数据与正文缓存。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy('web');

              try {
                // 先让「处理中」绘制出来，再开始遍历并删除缓存文件
                await yieldToUi();

                const result = await clearWebCache();
                await refresh();

                if (result.freed > 0) {
                  Alert.alert('已清理', `已释放 ${formatFileSize(result.freed)}。`);
                  return;
                }

                if (Platform.OS === 'android') {
                  Alert.alert(
                    result.requested ? '已请求清理' : '清理已排队',
                    result.requested
                      ? '已请求清除内置浏览器的网页缓存；Android 的缓存由系统维护，无法统计具体体积。'
                      : '内置浏览器还没准备好，清理请求已排队，页面就绪后会自动执行。',
                  );
                  return;
                }

                Alert.alert(
                  '没有释放空间',
                  '可能还没有可清理的缓存，或缓存文件正被内置浏览器占用。',
                );
              } catch (error) {
                Alert.alert('清理失败', getErrorMessage(error));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  };

  const handleClearAll = () => {
    if (!overview || busy) {
      return;
    }

    Alert.alert(
      '一键清理',
      `将清理正文缓存（${overview.chapterCache.chapters} 章，仅在线书，手动编辑过的章节会保留）、TTS 音频、书源脚本下载的缓存文件及索引（约 ${formatFileSize(sourceFiles?.bytes)}）与网页缓存，并删除最新一份之外的本地备份。导入的 TXT / EPUB 正文（${overview.chapterCache.localChapters} 章，约 ${formatFileSize(overview.chapterCache.localBytes)}）与 RSS 文章正文不会被删除。\n\n书架、书源、目录、阅读进度、书签与划线不受影响；导入的书籍与字体需要到各自页面删除。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清理',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              setBusy('all');

              try {
                const removedChapters = await clearChapterCache();
                const freedTts = clearTtsCache();
                const backups = clearOldBackups();
                const webClear = await clearWebCache();
                const sourceClear = describeSourceFileClear(clearSourceFileCache());

                await refresh();

                const parts = [
                  removedChapters > 0 ? `正文缓存 ${removedChapters} 章` : '',
                  freedTts > 0 ? `TTS 音频 ${formatFileSize(freedTts)}` : '',
                  sourceClear.summary,
                  backups.removed > 0
                    ? `旧备份 ${backups.removed} 份（${formatFileSize(backups.bytes)}）`
                    : '',
                  webClear.freed > 0 ? `网页缓存 ${formatFileSize(webClear.freed)}` : '',
                  webClear.requested ? '网页缓存（已请求清理）' : '',
                ].filter(Boolean);

                const failedNote = [
                  sourceClear.warning,
                  backups.failed > 0 ? `${backups.failed} 份旧备份没能删除。` : '',
                ].join('');
                const queuedNote = webClear.queued
                  ? '网页缓存清理已排队，内置浏览器就绪后会自动执行。'
                  : '';
                const clearedNote = parts.length > 0 ? `已清理 ${parts.join('、')}。` : '';

                Alert.alert(
                  failedNote ? '清理未全部完成' : '清理完成',
                  clearedNote + failedNote + queuedNote || '当前没有可清理的内容。',
                );
              } catch (error) {
                Alert.alert('清理失败', getErrorMessage(error));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  };

  const handleVacuum = () => {
    if (busy) {
      return;
    }

    Alert.alert(
      '整理数据库',
      '会对数据库执行 VACUUM：回收删除数据后留下的空闲页，数据库文件可能变小。\n\n整理期间请不要退出应用，耗时取决于数据量。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '开始整理',
          onPress: () => {
            void (async () => {
              setBusy('vacuum');

              try {
                const result = await vacuumDatabase();
                await refresh();
                const freed = Math.max(0, result.before - result.after);

                Alert.alert(
                  '整理完成',
                  freed > 0
                    ? `数据库 ${formatFileSize(result.before)} → ${formatFileSize(result.after)}，释放 ${formatFileSize(freed)}。`
                    : `数据库当前 ${formatFileSize(result.after)}，没有可回收的空闲页。`,
                );
              } catch (error) {
                Alert.alert('整理失败', getErrorMessage(error));
              } finally {
                setBusy(null);
              }
            })();
          },
        },
      ],
    );
  };

  const fileGroup = (key: StorageOverview['files'][number]['key']) =>
    overview?.files.find((group) => group.key === key);
  const sourceFiles = fileGroup('sourceFiles');

  /** 概览还没加载出来时，依赖统计的清理行给出的提示；加载成功后回落到各行原文案 */
  const unavailableHint = overview ? null : loadError ? '统计失败，点上方「重试」' : '统计中';

  const tablesMessage = overview
    ? [
        ...overview.database.tables.map((table) => `${table.label}：${table.rows} 行`),
        '',
        '正文缓存与阅读数据都在同一个数据库文件里，删除数据后可用「整理数据库」回收空间。',
      ].join('\n')
    : '';

  return (
    <Screen scroll>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>

        <AppText variant="headline">存储管理</AppText>

        <View style={styles.headerSide} />
      </View>

      <Card style={{ marginTop: theme.spacing.md }}>
        <AppText variant="caption1" color="secondaryLabel">
          应用已用空间
        </AppText>

        <AppText variant="largeTitle" style={{ marginTop: 2 }}>
          {overview ? formatFileSize(overview.totalBytes) : '—'}
        </AppText>

        <AppText variant="footnote" color="secondaryLabel" style={{ marginTop: theme.spacing.xs }}>
          {loadError ??
            '包含数据库、导入书籍与封面、字体、朗读缓存、书源文件缓存、本地备份与网页缓存；系统缓存与安装包不计入。'}
        </AppText>

        {loadError ? (
          <View style={{ marginTop: theme.spacing.sm }}>
            <AppButton label="重试" variant="secondary" onPress={() => void refresh()} />
          </View>
        ) : null}
      </Card>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          占用明细
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Database}
            title="数据库"
            subtitle={
              overview
                ? `含可清理正文缓存（在线书）${formatFileSize(overview.chapterCache.bytes)} · 导入书正文 ${formatFileSize(overview.chapterCache.localBytes)} · ${overview.database.tables.length} 项数据`
                : '统计中'
            }
            trailing={overview ? formatFileSize(overview.database.bytes) : '—'}
            showDivider
          />
          <ListRow
            icon={BookOpen}
            title="导入书籍"
            subtitle={
              fileGroup('bookFiles') ? `${fileGroup('bookFiles')?.count ?? 0} 个文件` : '统计中'
            }
            trailing={formatFileSize(fileGroup('bookFiles')?.bytes)}
            showDivider
          />
          <ListRow
            icon={FileImage}
            title="书籍封面"
            subtitle={fileGroup('covers') ? `${fileGroup('covers')?.count ?? 0} 个文件` : '统计中'}
            trailing={formatFileSize(fileGroup('covers')?.bytes)}
            showDivider
          />
          <ListRow
            icon={Type}
            title="导入字体"
            subtitle={fileGroup('fonts') ? `${fileGroup('fonts')?.count ?? 0} 个文件` : '统计中'}
            trailing={formatFileSize(fileGroup('fonts')?.bytes)}
            showDivider
          />
          <ListRow
            icon={Music}
            title="TTS 音频"
            subtitle={fileGroup('tts') ? `${fileGroup('tts')?.count ?? 0} 个文件` : '统计中'}
            trailing={formatFileSize(fileGroup('tts')?.bytes)}
            showDivider
          />
          <ListRow
            icon={Download}
            title="书源文件缓存"
            subtitle={
              sourceFiles ? `${sourceFiles.count} 个文件（含索引）` : (unavailableHint ?? '统计中')
            }
            trailing={sourceFiles ? formatFileSize(sourceFiles.bytes) : '—'}
            showDivider
          />
          <ListRow
            icon={FileArchive}
            title="本地备份"
            subtitle={fileGroup('backups') ? `${fileGroup('backups')?.count ?? 0} 份` : '统计中'}
            trailing={formatFileSize(fileGroup('backups')?.bytes)}
            showDivider
          />
          <ListRow
            icon={Globe}
            title="网页缓存"
            subtitle={
              Platform.OS === 'android' ? '由系统维护，无法统计体积' : 'WebView 与网络临时文件'
            }
            trailing={
              Platform.OS === 'android'
                ? '系统管理'
                : overview
                  ? formatFileSize(overview.webCacheBytes)
                  : '—'
            }
          />
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          自动清理
        </AppText>

        <Card style={{ gap: theme.spacing.sm }}>
          <AppText variant="subheadline">正文缓存上限</AppText>

          <View style={[styles.limitOptions, { gap: theme.spacing.sm }]}>
            {CHAPTER_CACHE_LIMIT_OPTIONS.map((option) => (
              <Chip
                key={option.label}
                label={option.label}
                selected={option.bytes === cacheLimitBytes}
                onPress={limitSaving ? undefined : () => handleSelectCacheLimit(option.bytes)}
              />
            ))}
          </View>

          <AppText variant="caption1" color="tertiaryLabel">
            {`未调整过时默认 ${DEFAULT_CHAPTER_CACHE_LIMIT_LABEL}；改为「不限」不会删除已有缓存。`}
          </AppText>

          <AppText variant="footnote" color="secondaryLabel">
            仅统计可重新下载的在线书正文。超过上限后，在写入章节正文或调整上限时按最久未缓存顺序自动删除；手动编辑过的章节、当前阅读章节、导入书与
            RSS 正文不会被删除，整书离线任务进行期间暂缓清理。选「不限」关闭自动清理。
          </AppText>
        </Card>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          清理
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Layers}
            title="清理正文缓存"
            subtitle={unavailableHint ?? '删除在线书的已缓存正文，阅读时重新下载；RSS 文章正文保留'}
            trailing={
              busy === 'chapter'
                ? '处理中'
                : overview
                  ? `${overview.chapterCache.chapters} 章 · ${formatFileSize(overview.chapterCache.bytes)}`
                  : '—'
            }
            showDivider
            onPress={overview ? handleClearChapterCache : undefined}
          />
          <ListRow
            icon={Music}
            title="清理 TTS 音频"
            subtitle={unavailableHint ?? 'HTTP TTS 生成的朗读音频缓存'}
            trailing={formatFileSize(fileGroup('tts')?.bytes)}
            showDivider
            onPress={overview ? handleClearTtsCache : undefined}
          />
          <ListRow
            icon={Download}
            title="清理书源文件缓存"
            subtitle={unavailableHint ?? '书源脚本下载的缓存文件及索引'}
            trailing={
              busy === 'sourceFiles'
                ? '处理中'
                : sourceFiles
                  ? formatFileSize(sourceFiles.bytes)
                  : '—'
            }
            showDivider
            onPress={sourceFiles && !busy ? handleClearSourceFileCache : undefined}
          />
          <ListRow
            icon={Trash2}
            title="清理旧备份"
            subtitle={unavailableHint ?? '只保留最新一份本地备份'}
            trailing={fileGroup('backups') ? `${fileGroup('backups')?.count ?? 0} 份` : '—'}
            showDivider
            onPress={overview ? handleClearOldBackups : undefined}
          />
          <ListRow
            icon={Eraser}
            title="清理网页缓存"
            subtitle="词典、RSS 与书源预览的内置浏览器缓存"
            trailing={busy === 'web' ? '处理中' : undefined}
            onPress={busy ? undefined : handleClearWebCache}
          />
        </Card>

        <View style={{ marginTop: theme.spacing.sm }}>
          <AppButton
            label={busy === 'all' ? '正在清理' : '一键清理'}
            icon={Eraser}
            variant="secondary"
            fullWidth
            disabled={busy !== null || !overview}
            onPress={handleClearAll}
          />
        </View>
      </View>

      <View style={{ marginTop: theme.layout.sectionGap }}>
        <AppText
          variant="footnote"
          color="secondaryLabel"
          style={{ marginBottom: theme.spacing.sm, marginLeft: theme.spacing.xs }}
        >
          数据库
        </AppText>

        <Card padded={false}>
          <ListRow
            icon={Database}
            title="数据表行数"
            subtitle="查看各表当前的记录数"
            trailing={overview ? `${overview.database.tables.length} 项` : '—'}
            showDivider
            onPress={() => setTablesOpen(true)}
          />
          <ListRow
            icon={Wrench}
            title={busy === 'vacuum' ? '正在整理数据库' : '整理数据库'}
            subtitle="VACUUM 回收删除数据后的空闲页"
            onPress={handleVacuum}
          />
        </Card>
      </View>

      <AppText
        variant="footnote"
        color="tertiaryLabel"
        style={{ marginTop: theme.spacing.lg, marginHorizontal: theme.spacing.xs }}
      >
        导入的书籍与字体属于用户数据，不在这里批量删除：书籍在「本地书籍」移除，字体在阅读页「排版 →
        字体」里删除。导入的 TXT / EPUB 正文与 RSS 文章正文同样不参与正文缓存清理。
      </AppText>

      {Platform.OS === 'android' ? (
        <View style={styles.hiddenWeb} pointerEvents="none">
          <WebView
            ref={webRef}
            source={{ html: '<html><body></body></html>' }}
            onLoadEnd={() => {
              if (!pendingWebClearRef.current) {
                return;
              }

              pendingWebClearRef.current = false;
              requestWebCacheClear();
            }}
          />
        </View>
      ) : null}

      <MessageDialog
        visible={tablesOpen}
        title="数据表行数"
        message={tablesMessage}
        onClose={() => setTablesOpen(false)}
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
    width: 44,
    alignItems: 'flex-start',
  },
  limitOptions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  hiddenWeb: {
    position: 'absolute',
    left: -200,
    top: -200,
    width: 1,
    height: 1,
    opacity: 0,
  },
});
