import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Modal, StyleSheet, TextInput, View } from 'react-native';

import { AppButton } from '@/components/ui/AppButton';
import { AppText } from '@/components/ui/AppText';
import { SourceWebPage } from '@/components/ui/SourceWebPage';
import {
  setSourceBrowserPageListener,
  setSourceVerificationListener,
  type SourceBrowserPage,
  type SourceVerificationRequest,
} from '@/services/sourceBrowser';
import { useAppTheme } from '@/theme';

/**
 * 全局书源网页与验证码弹层宿主。
 *
 * 挂在根布局，供任意入口的 startBrowser / startBrowserAwait /
 * getVerificationCode 调用，不必每个书源入口各自维护一份弹层。
 */
export function SourceBrowserHost() {
  const theme = useAppTheme();
  const [page, setPage] = useState<SourceBrowserPage | null>(null);
  const [verification, setVerification] = useState<SourceVerificationRequest | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    setSourceBrowserPageListener((next) => setPage(next));
    setSourceVerificationListener((request) => {
      setCode('');
      setVerification(request);
    });

    return () => {
      setSourceBrowserPageListener(null);
      setSourceVerificationListener(null);
    };
  }, []);

  const closeVerification = (value: string) => {
    const active = verification;
    setVerification(null);
    setCode('');
    active?.resolve(value);
  };

  return (
    <>
      <SourceWebPage
        page={page ? { url: page.url, title: page.title, html: page.html } : null}
        capture={page?.capture === true}
        onClose={(html, meta) => {
          const active = page;
          setPage(null);
          active?.resolve?.({ html, cookie: meta?.cookie, url: meta?.url });
        }}
      />

      <Modal
        visible={verification !== null}
        transparent
        animationType="fade"
        onRequestClose={() => closeVerification('')}
      >
        <View style={styles.backdrop}>
          <View
            style={[
              styles.card,
              {
                backgroundColor: theme.colors.surface,
                padding: theme.spacing.lg,
                borderRadius: theme.radius.lg,
              },
            ]}
          >
            <AppText variant="headline">输入验证码</AppText>
            <AppText
              variant="caption1"
              color="secondaryLabel"
              style={{ marginTop: theme.spacing.xs }}
            >
              按图片输入验证码，确定后交给书源继续执行。
            </AppText>

            {verification ? (
              <Image
                source={{ uri: verification.imageUrl }}
                style={[styles.captcha, { marginTop: theme.spacing.md }]}
                contentFit="contain"
              />
            ) : null}

            <TextInput
              value={code}
              onChangeText={setCode}
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="验证码"
              placeholderTextColor={theme.colors.tertiaryLabel}
              style={[
                styles.input,
                {
                  color: theme.colors.label,
                  borderColor: theme.colors.separator,
                  backgroundColor: theme.colors.background,
                  borderRadius: theme.radius.sm,
                  paddingHorizontal: theme.spacing.md,
                  marginTop: theme.spacing.md,
                },
              ]}
            />

            <View style={[styles.actions, { marginTop: theme.spacing.md }]}>
              <AppButton variant="secondary" label="取消" onPress={() => closeVerification('')} />
              <AppButton label="确定" onPress={() => closeVerification(code.trim())} />
            </View>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
  },
  card: {
    width: '100%',
    maxWidth: 360,
  },
  captcha: {
    width: '100%',
    height: 80,
  },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    fontSize: 15,
    paddingVertical: 10,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
  },
});
