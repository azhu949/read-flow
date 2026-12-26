import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { ChevronLeft, Trash2 } from 'lucide-react-native';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Alert, StyleSheet, Switch, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { SourceDisclosureHeader } from '@/features/source/components/SourceDisclosureHeader';
import { FormField } from '@/components/ui/FormField';
import { IconButton } from '@/components/ui/IconButton';
import { Screen } from '@/components/ui/Screen';
import { isScriptHeader } from '@/engine/source/legadoHeader';
import { loadRssSourceVariables, saveRssSourceVariables } from '@/services/rssSession';
import {
  RSS_SOURCE_FIELD_DEFAULTS,
  isValidRssSourceUrl,
  type RssSource,
  type RssSourceDraft,
} from '@/services/rssSources';
import { useRssSourcesStore } from '@/stores/rssSourcesStore';
import { findRssBookId } from '@/services/rssToBook';
import { useAppTheme } from '@/theme';
import { getErrorMessage } from '@/utils/errors';

/**
 * RSS 源编辑。
 *
 * 字段与 Legado 的订阅源一一对应：基本信息、列表规则与正文规则；
 * 列表规则留空时按标准 RSS/Atom 解析，填写时要求同时给出标题与链接规则。
 */

const LAYOUTS = ['列表', '单列', '双列', '瀑布', '三列'];
const ADVANCED_GROUPS = [
  {
    title: '登录与请求',
    fields: [
      ['loginUrl', '登录地址或脚本'],
      ['loginUi', '登录表单'],
      ['loginCheckJs', '登录检查脚本'],
      ['concurrentRate', '请求限速', '填毫秒数，或填 2/1000 表示每秒最多两次请求'],
      ['coverDecodeJs', '封面解码脚本'],
    ],
    toggles: [['enabledCookieJar', '自动保存响应 Cookie']],
  },
  {
    title: '网页与起始页',
    fields: [
      [
        'startHtml',
        '起始页 HTML',
        '可填 HTML 或返回 HTML 的脚本。留空进入列表，单 URL 源优先打开网址。',
      ],
      ['startStyle', '起始页 CSS'],
      ['startJs', '起始页脚本'],
      ['style', '正文 CSS'],
      ['preloadJs', '页面加载前脚本'],
      ['injectJs', '页面加载后脚本'],
      [
        'contentWhitelist',
        '资源白名单',
        '用逗号分隔网址前缀或正则表达式。填写黑名单后只使用黑名单。',
      ],
      ['contentBlacklist', '资源黑名单'],
      ['shouldOverrideUrlLoading', '跳转拦截脚本', '通过 url 读取目标地址，返回 true 拦截。'],
    ],
    toggles: [
      ['enableJs', '允许网页运行 JavaScript'],
      ['loadWithBaseUrl', '按原网址解析相对链接'],
      ['cacheFirst', '打开网页时优先使用缓存'],
      ['showWebLog', '记录网页控制台日志'],
    ],
  },
] as const;

function toDraft(target: RssSource | null): RssSourceDraft {
  if (!target) {
    return { sourceUrl: '', ...RSS_SOURCE_FIELD_DEFAULTS };
  }

  const { id: _id, order: _order, ...draft } = target;
  return draft;
}

function parseHeaderText(text: string): Record<string, string> {
  const parsed: unknown = JSON.parse(text);

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求头必须是 JSON 对象');
  }

  const headers: Record<string, string> = {};

  Object.entries(parsed as Record<string, unknown>).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      headers[key] = String(value);
    }
  });

  return headers;
}

export default function RssSourceEditScreen() {
  const theme = useAppTheme();
  const router = useRouter();
  const params = useLocalSearchParams<{ id?: string }>();
  const editingId = typeof params.id === 'string' && params.id.length > 0 ? params.id : null;

  const sources = useRssSourcesStore((state) => state.sources);
  const loaded = useRssSourcesStore((state) => state.loaded);
  const loadError = useRssSourcesStore((state) => state.loadError);
  const load = useRssSourcesStore((state) => state.load);
  const addSource = useRssSourcesStore((state) => state.addSource);
  const updateSource = useRssSourcesStore((state) => state.updateSource);
  const removeSource = useRssSourcesStore((state) => state.removeSource);

  const target = editingId ? (sources.find((source) => source.id === editingId) ?? null) : null;
  const missingSource = editingId !== null && loaded && target === null;

  const [expanded, setExpanded] = useState<string | null>(null);
  const [patch, setPatch] = useState<Partial<RssSourceDraft>>({});
  const [headerPatch, setHeaderPatch] = useState<string | null>(null);
  const [variablesText, setVariablesText] = useState('');
  const [variablesDirty, setVariablesDirty] = useState(false);
  const variablesLoadedRef = useRef<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void load();

      if (!editingId) {
        return undefined;
      }

      let canceled = false;

      void loadRssSourceVariables(editingId)
        .catch(() => ({}))
        .then((variables) => {
          if (canceled || variablesLoadedRef.current === editingId) {
            return;
          }

          variablesLoadedRef.current = editingId;
          setVariablesDirty(false);
          setVariablesText(
            Object.keys(variables).length > 0 ? JSON.stringify(variables, null, 2) : '',
          );
        });

      return () => {
        canceled = true;
      };
    }, [editingId, load]),
  );

  const draft = useMemo(() => ({ ...toDraft(target), ...patch }), [patch, target]);
  const headerText =
    headerPatch ??
    (target?.headerScript ||
      (target && Object.keys(target.header).length > 0
        ? JSON.stringify(target.header, null, 2)
        : ''));

  const goBack = () => {
    if (router.canGoBack()) {
      router.back();
      return;
    }

    router.replace('/rss-sources');
  };

  const updateDraft = (next: Partial<RssSourceDraft>) => {
    setPatch((current) => ({ ...current, ...next }));
  };

  const handleSave = async () => {
    // 加载完成前或源已被删除时都不能保存，否则 updateSource 会静默丢弃修改
    if (editingId && !target) {
      Alert.alert(
        '无法保存',
        loaded ? '订阅源不存在或已被删除。' : '订阅源还未加载完成，请稍后再试。',
      );
      return;
    }

    const sourceUrl = draft.sourceUrl.trim();

    if (!isValidRssSourceUrl(sourceUrl)) {
      Alert.alert(
        '地址有误',
        '订阅地址必须以 http(s):// 开头，例如 https://example.com/feed.xml。',
      );
      return;
    }

    const headerScript = isScriptHeader(headerText) ? headerText.trim() : '';
    let header: Record<string, string>;

    try {
      header = !headerScript && headerText.trim() ? parseHeaderText(headerText) : {};
    } catch (error) {
      Alert.alert('请求头有误', error instanceof Error ? error.message : '请检查 JSON 格式');
      return;
    }

    const usesRuleList = draft.ruleArticles.trim().length > 0;

    if (usesRuleList && !draft.ruleTitle.trim()) {
      Alert.alert('缺少标题规则', '填写列表规则 ruleArticles 后，还需要标题规则 ruleTitle。');
      return;
    }

    if (usesRuleList && !draft.ruleLink.trim()) {
      Alert.alert('缺少链接规则', '填写列表规则 ruleArticles 后，还需要链接规则 ruleLink。');
      return;
    }

    let parsedVariables: Record<string, unknown> | null = null;

    if (editingId && variablesDirty) {
      const rawVariables = variablesText.trim();

      if (rawVariables) {
        try {
          const parsed: unknown = JSON.parse(rawVariables);

          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('INVALID_VARIABLES');
          }

          parsedVariables = parsed as Record<string, unknown>;
        } catch (error) {
          Alert.alert(
            '源变量有误',
            error instanceof Error && error.message === 'INVALID_VARIABLES'
              ? '源变量必须是 JSON 对象。'
              : '请检查 JSON 格式。',
          );
          return;
        }
      } else {
        parsedVariables = {};
      }
    }

    const payload: RssSourceDraft = { ...draft, sourceUrl, header, headerScript };

    // 改地址会把已转书籍的绑定一起迁走；先告知并确认，避免误改常见域名或协议前缀
    if (editingId && target && target.sourceUrl !== sourceUrl) {
      const confirmed = await new Promise<boolean>((resolve) => {
        Alert.alert(
          '修改订阅地址',
          '已转为书籍的订阅会同步更新绑定，章节、阅读进度与收藏都会保留。确定修改？',
          [
            { text: '取消', style: 'cancel', onPress: () => resolve(false) },
            { text: '修改', onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) },
        );
      });

      if (!confirmed) {
        return;
      }
    }

    try {
      if (editingId) {
        if (!(await updateSource(editingId, payload))) {
          Alert.alert('无法保存', '订阅源不存在，或订阅地址与其它订阅源重复，请检查后重试。');
          return;
        }

        if (parsedVariables) {
          try {
            await saveRssSourceVariables(editingId, parsedVariables);
          } catch (error) {
            Alert.alert('源变量保存失败', getErrorMessage(error));
            return;
          }
        }

        goBack();
        return;
      }

      if (!(await addSource(payload))) {
        Alert.alert('无法保存', '订阅地址已存在，或订阅源数量已达上限。');
        return;
      }

      goBack();
    } catch (error) {
      Alert.alert('保存失败', getErrorMessage(error));
    }
  };

  const handleDelete = () => {
    if (!editingId) {
      return;
    }

    void (async () => {
      const convertedBookId = target ? await findRssBookId(target.sourceUrl) : null;
      const name = target?.sourceName || editingId;

      Alert.alert(
        '删除订阅源',
        convertedBookId
          ? `确定删除「${name}」？\n\n已转书籍与收藏仍保留，但未缓存章节将无法再抓取。`
          : `确定删除「${name}」？`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                try {
                  await removeSource(editingId);
                  goBack();
                } catch (error) {
                  Alert.alert('删除失败', getErrorMessage(error));
                }
              })();
            },
          },
        ],
      );
    })();
  };

  return (
    <Screen scroll contentStyle={{ gap: theme.spacing.lg, paddingTop: theme.spacing.lg }}>
      <View style={[styles.header, { paddingTop: theme.spacing.sm }]}>
        <View style={styles.headerSide}>
          <IconButton icon={ChevronLeft} label="返回" onPress={goBack} />
        </View>
        <AppText variant="headline">{editingId ? '编辑订阅源' : '新建订阅源'}</AppText>
        <View style={[styles.headerSide, styles.headerActions]}>
          {editingId ? (
            <IconButton icon={Trash2} label="删除订阅源" onPress={handleDelete} />
          ) : null}
        </View>
      </View>

      {missingSource ? (
        <AppText variant="subheadline" color="danger" style={{ marginTop: theme.spacing.md }}>
          订阅源不存在或已被删除。
        </AppText>
      ) : null}

      {loadError ? (
        <AppText variant="subheadline" color="danger" style={{ marginTop: theme.spacing.md }}>
          订阅源读取失败：{loadError}
        </AppText>
      ) : null}

      <View style={{ gap: theme.spacing.lg }}>
        <AppText variant="subheadline" color="secondaryLabel">
          基本信息
        </AppText>

        <FormField
          label="订阅地址"
          value={draft.sourceUrl}
          onChangeText={(sourceUrl) => updateDraft({ sourceUrl })}
          placeholder="https://example.com/feed.xml"
          hint="标准 RSS/Atom 地址，或站点列表页地址"
          autoCapitalize="none"
        />

        <FormField
          label="名称"
          value={draft.sourceName}
          onChangeText={(sourceName) => updateDraft({ sourceName })}
          placeholder="留空时使用订阅地址"
        />

        <FormField
          label="图标地址"
          value={draft.sourceIcon}
          onChangeText={(sourceIcon) => updateDraft({ sourceIcon })}
          placeholder="可留空"
          autoCapitalize="none"
        />

        <FormField
          label="分组"
          value={draft.sourceGroup}
          onChangeText={(sourceGroup) => updateDraft({ sourceGroup })}
          placeholder="例如：资讯、博客"
        />

        <FormField
          label="备注"
          value={draft.sourceComment}
          onChangeText={(sourceComment) => updateDraft({ sourceComment })}
          placeholder="可留空"
          multiline
        />

        <FormField
          label="变量说明"
          value={draft.variableComment}
          onChangeText={(variableComment) => updateDraft({ variableComment })}
          placeholder="描述源变量的用途，可留空"
          hint="对应 Legado 的 variableComment，仅作说明"
          multiline
        />
      </View>

      <View style={{ gap: theme.spacing.lg }}>
        <AppText variant="subheadline" color="secondaryLabel">
          抓取
        </AppText>

        <FormField
          label="分类地址"
          value={draft.sortUrl}
          onChangeText={(sortUrl) => updateDraft({ sortUrl })}
          placeholder="留空使用订阅地址"
          hint="列表页地址；多个分类写成 名称::地址，用 && 或换行分隔，也可由脚本返回或写 JSON 对象；支持 {{page}} 与源变量"
          autoCapitalize="none"
        />

        <View style={styles.switchRow}>
          <View style={styles.switchLabel}>
            <AppText variant="body">单 URL 源</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              直接打开分类地址或订阅地址，跳过文章列表
            </AppText>
          </View>
          <Switch
            accessibilityLabel="单 URL 源"
            value={draft.singleUrl}
            onValueChange={(singleUrl) => updateDraft({ singleUrl })}
            trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
          />
        </View>

        <FormField
          label="请求头"
          value={headerText}
          onChangeText={setHeaderPatch}
          placeholder={'{\n  "Referer": "https://example.com"\n}'}
          hint="JSON 对象或请求头脚本，可留空"
          multiline
          autoCapitalize="none"
        />
      </View>

      <View style={{ gap: theme.spacing.lg }}>
        <AppText variant="subheadline" color="secondaryLabel">
          列表规则
        </AppText>

        <AppText variant="caption1" color="tertiaryLabel">
          全部留空时按标准 RSS/Atom 解析；填写后按选择器或脚本抓取， 标题与链接规则必填。
        </AppText>

        <View style={{ gap: theme.spacing.sm }}>
          <AppText variant="body">列表样式</AppText>
          <View style={styles.layoutChoices}>
            {LAYOUTS.map((label, articleStyle) => (
              <Chip
                key={label}
                label={label}
                selected={draft.articleStyle === articleStyle}
                onPress={() => updateDraft({ articleStyle })}
              />
            ))}
          </View>
        </View>
        {(
          [
            ['enableReadRecord', '记录已读文章'],
            ['preload', '接近列表底部时加载下一页'],
          ] as const
        ).map(([name, label]) => (
          <View key={name} style={styles.switchRow}>
            <AppText style={styles.switchLabel} variant="body">
              {label}
            </AppText>
            <Switch
              accessibilityLabel={label}
              value={draft[name]}
              onValueChange={(value) => updateDraft({ [name]: value })}
            />
          </View>
        ))}

        <FormField
          label="列表 ruleArticles"
          value={draft.ruleArticles}
          onChangeText={(ruleArticles) => updateDraft({ ruleArticles })}
          placeholder="例如 class.item 或 <js>...</js>"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="下一页 ruleNextPage"
          value={draft.ruleNextPage}
          onChangeText={(ruleNextPage) => updateDraft({ ruleNextPage })}
          placeholder="填 PAGE 按页码翻页，或选择器 / 脚本"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="标题 ruleTitle"
          value={draft.ruleTitle}
          onChangeText={(ruleTitle) => updateDraft({ ruleTitle })}
          placeholder="例如 class.title@text"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="时间 rulePubDate"
          value={draft.rulePubDate}
          onChangeText={(rulePubDate) => updateDraft({ rulePubDate })}
          placeholder="例如 class.time@text"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="描述 ruleDescription"
          value={draft.ruleDescription}
          onChangeText={(ruleDescription) => updateDraft({ ruleDescription })}
          placeholder="列表摘要，可留空"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="图片 ruleImage"
          value={draft.ruleImage}
          onChangeText={(ruleImage) => updateDraft({ ruleImage })}
          placeholder="例如 tag.img@src"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="链接 ruleLink"
          value={draft.ruleLink}
          onChangeText={(ruleLink) => updateDraft({ ruleLink })}
          placeholder="例如 tag.a@href"
          multiline
          autoCapitalize="none"
        />
      </View>

      <View style={{ gap: theme.spacing.lg }}>
        <AppText variant="subheadline" color="secondaryLabel">
          正文与脚本
        </AppText>

        <FormField
          label="正文 ruleContent"
          value={draft.ruleContent}
          onChangeText={(ruleContent) => updateDraft({ ruleContent })}
          placeholder="例如 class.article@html"
          hint="留空时标准订阅使用自带正文或摘要，自定义列表打开原网页"
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="正文下一页 nextContentUrl"
          value={draft.nextContentUrl}
          onChangeText={(nextContentUrl) => updateDraft({ nextContentUrl })}
          multiline
          autoCapitalize="none"
        />

        <FormField
          label="jsLib"
          value={draft.jsLib}
          onChangeText={(jsLib) => updateDraft({ jsLib })}
          placeholder="公共函数库，规则脚本会先加载"
          multiline
          autoCapitalize="none"
        />

        {editingId ? (
          <FormField
            label="源变量"
            value={variablesText}
            onChangeText={(value) => {
              setVariablesText(value);
              setVariablesDirty(true);
            }}
            placeholder={'{\n  "token": ""\n}'}
            hint="JSON 对象，可留空；脚本里用 source.getVariable() 读取、setVariable() 写回，地址模板可用 {{变量名}}"
            multiline
            autoCapitalize="none"
          />
        ) : null}

        <View style={styles.switchRow}>
          <View style={styles.switchLabel}>
            <AppText variant="body">启用订阅源</AppText>
            <AppText variant="caption1" color="secondaryLabel">
              关闭后不出现在订阅页
            </AppText>
          </View>
          <Switch
            value={draft.enabled ?? true}
            onValueChange={(enabled) => updateDraft({ enabled })}
            trackColor={{ false: theme.colors.separator, true: theme.colors.accent }}
          />
        </View>
      </View>

      {ADVANCED_GROUPS.map((group) => (
        <View key={group.title} style={{ gap: theme.spacing.md }}>
          <SourceDisclosureHeader
            title={group.title}
            meta={expanded === group.title ? '收起' : '展开'}
            expanded={expanded === group.title}
            onPress={() => setExpanded((current) => (current === group.title ? null : group.title))}
          />
          {expanded === group.title ? (
            <>
              {group.toggles.map(([name, label]) => (
                <View key={name} style={styles.switchRow}>
                  <AppText variant="body" style={styles.switchLabel}>
                    {label}
                  </AppText>
                  <Switch
                    accessibilityLabel={label}
                    value={draft[name]}
                    onValueChange={(value) => updateDraft({ [name]: value })}
                  />
                </View>
              ))}
              {group.fields.map(([name, label, hint]) => (
                <FormField
                  key={name}
                  label={label + ' ' + name}
                  value={draft[name]}
                  onChangeText={(value) => updateDraft({ [name]: value })}
                  multiline={name !== 'concurrentRate'}
                  autoCapitalize="none"
                  hint={hint}
                />
              ))}
            </>
          ) : null}
        </View>
      ))}

      <AppButton
        label={editingId ? '保存修改' : '添加订阅源'}
        onPress={() => {
          void handleSave();
        }}
        fullWidth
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
  headerActions: {
    justifyContent: 'flex-end',
  },
  headerSide: {
    width: 96,
    flexDirection: 'row',
    alignItems: 'center',
  },
  layoutChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  switchLabel: {
    flex: 1,
    gap: 2,
  },
});
