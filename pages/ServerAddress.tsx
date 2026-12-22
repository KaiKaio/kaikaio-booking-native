import React, { useState } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  Text,
  TextInput,
  ScrollView,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { RootStackParamList } from '../types/navigation';
import { theme } from '@/theme';
import request from '../request';
import { clearAuthToken, clearStoredAccount } from '@/utils/authStorage';
import { clearUserLocalData } from '@/utils/storage';
import {
  getBaseUrlOrNull,
  normalizeBaseUrl,
  saveServerAddress,
  withTemporaryBaseUrl,
} from '@/utils/serverConfig';

const ServerAddress = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const [input, setInput] = useState(() => getBaseUrlOrNull() || '');
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [riskAccepted, setRiskAccepted] = useState(false);

  const currentOrigin = getBaseUrlOrNull();
  let previewOrigin: string | null = null;
  try {
    previewOrigin = input.trim() ? normalizeBaseUrl(input) : null;
  } catch {
    previewOrigin = null;
  }
  const isHttp = (previewOrigin ?? currentOrigin ?? '').startsWith('http://');

  const handleTestConnection = async () => {
    let origin: string;
    try {
      origin = normalizeBaseUrl(input);
    } catch (err) {
      Alert.alert('地址无效', err instanceof Error ? err.message : '地址格式不正确');
      return;
    }

    setTesting(true);
    try {
      const res = await withTemporaryBaseUrl(origin, () =>
        request('/api/user/public_key', { method: 'GET', noAuth: true, timeout: 5000 })
      );
      const pem = res?.data?.publicKey || res?.msg;
      if (typeof pem === 'string' && pem.includes('BEGIN PUBLIC KEY')) {
        Alert.alert('连接成功', '已连接到 Kaikaio 服务器');
      } else {
        Alert.alert('无法连接到 Kaikaio 服务器');
      }
    } catch {
      Alert.alert('无法连接到 Kaikaio 服务器');
    } finally {
      setTesting(false);
    }
  };

  const performSave = async (origin: string) => {
    setSaving(true);
    try {
      await saveServerAddress(origin, { insecure: origin.startsWith('http://') });
      // 切换服务器后，旧服务器的登录态与本地缓存必须一并清空，避免串号
      await clearAuthToken();
      try {
        await clearStoredAccount();
        await clearUserLocalData();
      } catch (err) {
        console.warn('[ServerAddress] 清理旧服务器本地数据失败', err);
      }
      Alert.alert(
        '保存成功',
        '服务器地址已保存，请重启 App 使其生效。',
        [
          {
            text: '确定',
            onPress: () => navigation.replace('Login'),
          },
        ]
      );
    } catch (err) {
      Alert.alert('保存失败', err instanceof Error ? err.message : '保存服务器地址失败');
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    let origin: string;
    try {
      origin = normalizeBaseUrl(input);
    } catch (err) {
      Alert.alert('地址无效', err instanceof Error ? err.message : '地址格式不正确');
      return;
    }

    const needsRiskConfirm = origin.startsWith('http://') && !__DEV__ && !riskAccepted;
    if (needsRiskConfirm) {
      Alert.alert(
        '安全风险确认',
        '该地址使用 HTTP 明文传输，密码与记账数据可能被同一网络中的他人截获。确定继续？',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '确定继续',
            style: 'destructive',
            onPress: () => {
              setRiskAccepted(true);
              performSave(origin);
            },
          },
        ]
      );
      return;
    }

    performSave(origin);
  };

  const busy = testing || saving;

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
        >
          <Icon name="arrow-back" size={24} color={theme.colors.text.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>服务器地址</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView style={styles.container} contentContainerStyle={styles.contentContainer}>
        {isHttp && (
          <View style={styles.warningBadge}>
            <Text style={styles.warningBadgeText}>⚠ 明文连接</Text>
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.description}>
            填你自己的 Kaikaio 服务器，例如 https://kaikaio.example.com 或 http://192.168.1.10:7009
          </Text>

          <Text style={styles.label}>服务器地址</Text>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="https://kaikaio.example.com 或 http://192.168.1.10:7009"
            placeholderTextColor={theme.colors.text.placeholder}
            keyboardType="url"
            autoCapitalize="none"
            autoCorrect={false}
            editable={!busy}
          />

          <View style={styles.infoRow}>
            <Text style={styles.infoLabel}>当前地址</Text>
            <Text style={styles.infoValue} numberOfLines={1}>
              {currentOrigin || '未配置'}
            </Text>
          </View>

          {isHttp && !__DEV__ && (
            <TouchableOpacity
              style={styles.riskRow}
              onPress={() => setRiskAccepted(!riskAccepted)}
              activeOpacity={0.7}
              disabled={busy}
            >
              <Icon
                name={riskAccepted ? 'check-box' : 'check-box-outline-blank'}
                size={22}
                color={theme.colors.primary}
              />
              <Text style={styles.riskText}>我已了解 HTTP 明文传输的风险</Text>
            </TouchableOpacity>
          )}

          <TouchableOpacity
            style={[styles.secondaryButton, busy && styles.buttonDisabled]}
            onPress={handleTestConnection}
            activeOpacity={busy ? 1 : 0.7}
            disabled={busy}
          >
            <Text style={styles.secondaryButtonText}>
              {testing ? '测试中...' : '测试连接'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.primaryButton, busy && styles.buttonDisabled]}
            onPress={handleSave}
            activeOpacity={busy ? 1 : 0.7}
            disabled={busy}
          >
            <Text style={styles.primaryButtonText}>
              {saving ? '保存中...' : '保存并切换'}
            </Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: theme.colors.background.paper,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  backButton: {
    width: 40,
    height: 40,
    justifyContent: 'center',
    alignItems: 'center',
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: theme.colors.text.primary,
  },
  container: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  contentContainer: {
    padding: 16,
    paddingBottom: 40,
  },
  warningBadge: {
    alignSelf: 'flex-start',
    backgroundColor: theme.colors.status.warning,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 6,
    marginBottom: 12,
  },
  warningBadgeText: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.text.inverse,
  },
  card: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
    color: theme.colors.text.secondary,
    marginBottom: 20,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginBottom: 8,
    marginLeft: 4,
  },
  input: {
    width: '100%',
    height: 50,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    borderRadius: 8,
    backgroundColor: theme.colors.background.neutral,
    marginBottom: 16,
    paddingHorizontal: 16,
    fontSize: 15,
    color: theme.colors.text.primary,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    marginBottom: 16,
  },
  infoLabel: {
    fontSize: 14,
    color: theme.colors.text.secondary,
  },
  infoValue: {
    flex: 1,
    textAlign: 'right',
    marginLeft: 12,
    fontSize: 14,
    color: theme.colors.text.primary,
    fontWeight: '500',
  },
  riskRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 16,
  },
  riskText: {
    marginLeft: 8,
    fontSize: 14,
    color: theme.colors.text.secondary,
    flex: 1,
  },
  secondaryButton: {
    width: '100%',
    height: 50,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.background.paper,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  secondaryButtonText: {
    fontSize: 16,
    fontWeight: '600',
    color: theme.colors.primary,
  },
  primaryButton: {
    width: '100%',
    height: 54,
    borderRadius: 8,
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: theme.colors.primary,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 4,
  },
  primaryButtonText: {
    fontSize: 17,
    fontWeight: '600',
    color: theme.colors.text.inverse,
    letterSpacing: 1,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
});

export default ServerAddress;
