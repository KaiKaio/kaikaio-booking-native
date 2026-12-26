import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { SafeAreaView } from 'react-native-safe-area-context';
import { theme } from '@/theme';
import { RootStackParamList } from '../types/navigation';
import ConfirmDialog, { ConfirmDialogConfig } from '../components/ConfirmDialog';
import { getAuthToken } from '../utils/authStorage';
import { decodeJwtPayload, findCurrentSessionId, formatSessionTime } from '../utils/session';
import { useLocalLogout } from '../hooks/useLocalLogout';
import { showToast } from '../utils/toast';
import {
  UserSession,
  getSessions,
  revokeSession,
  logoutAll,
} from '../services/user';

const Sessions = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const performLocalLogout = useLocalLogout();

  const [sessions, setSessions] = useState<UserSession[]>([]);
  const [currentId, setCurrentId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmConfig, setConfirmConfig] = useState<ConfirmDialogConfig | null>(null);

  const loadSessions = useCallback(async () => {
    try {
      const [res, token] = await Promise.all([getSessions(), getAuthToken()]);
      const list = Array.isArray(res?.data?.sessions) ? res.data!.sessions : [];
      setSessions(list);
      setError(null);
      setCurrentId(findCurrentSessionId(list, decodeJwtPayload(token)));
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载设备列表失败');
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await loadSessions();
      if (mounted) setLoading(false);
    })();
    return () => {
      mounted = false;
    };
  }, [loadSessions]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadSessions();
    setRefreshing(false);
  };

  const retryLoad = async () => {
    setLoading(true);
    await loadSessions();
    setLoading(false);
  };

  const performRevoke = async (session: UserSession, isCurrent: boolean) => {
    setBusy(true);
    try {
      await revokeSession(session.id);
      if (isCurrent) {
        await performLocalLogout();
        return;
      }
      await loadSessions();
      showToast('设备已下线');
    } catch (err) {
      Alert.alert('提示', err instanceof Error ? err.message : '下线失败，请重试');
      await loadSessions();
    } finally {
      setBusy(false);
    }
  };

  const handleRevokePress = (session: UserSession) => {
    const isCurrent = session.id === currentId;
    setConfirmConfig({
      title: '下线设备',
      message: isCurrent
        ? '下线当前设备后将返回登录页，确定继续吗？'
        : `确定下线「${session.device || '未知设备'}」吗？该设备将被踢出登录。`,
      cancelText: '取消',
      confirmText: '下线',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performRevoke(session, isCurrent);
      },
    });
  };

  const performLogoutAll = async () => {
    setBusy(true);
    try {
      await logoutAll();
      await performLocalLogout();
    } catch (err) {
      Alert.alert('提示', err instanceof Error ? err.message : '退出全部设备失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const confirmLogoutAll = () => {
    setConfirmConfig({
      title: '退出全部设备',
      message: '所有设备（含当前设备）都将被下线，需要重新登录。确定继续吗？',
      cancelText: '取消',
      confirmText: '确定退出',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performLogoutAll();
      },
    });
  };

  const performLogoutOthers = async (targets: UserSession[]) => {
    setBusy(true);
    try {
      const results = await Promise.allSettled(targets.map(session => revokeSession(session.id)));
      const failedCount = results.filter(result => {
        if (result.status === 'fulfilled') return false;
        const message = result.reason instanceof Error ? result.reason.message : '';
        // 会话已不存在视为已下线
        return message !== '会话不存在';
      }).length;

      await loadSessions();
      if (failedCount > 0) {
        Alert.alert('提示', `有 ${failedCount} 台设备下线失败，请重试`);
      } else {
        showToast('已退出其他设备');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleLogoutOthers = () => {
    if (currentId === null) {
      // 无法识别当前设备时退化为全端下线，避免误踢当前会话
      confirmLogoutAll();
      return;
    }
    const others = sessions.filter(session => session.id !== currentId);
    if (others.length === 0) {
      Alert.alert('提示', '没有其他已登录设备');
      return;
    }
    setConfirmConfig({
      title: '退出其他设备',
      message: `确定退出其余 ${others.length} 台设备吗？当前设备将保持登录。`,
      cancelText: '取消',
      confirmText: '确定退出',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performLogoutOthers(others);
      },
    });
  };

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          onPress={() => navigation.goBack()}
          accessibilityLabel="返回"
        >
          <Icon name="arrow-back" size={24} color={theme.colors.text.primary} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>登录设备</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.contentContainer}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
          />
        }
      >
        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
          </View>
        ) : error ? (
          <View style={styles.centerBox}>
            <Text style={styles.errorText}>{error}</Text>
            <TouchableOpacity style={styles.retryButton} onPress={retryLoad}>
              <Text style={styles.retryButtonText}>重试</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <>
            <Text style={styles.sectionHint}>
              以下为当前账号的有效登录会话，下线后该设备需重新登录。
            </Text>

            {sessions.length === 0 ? (
              <View style={styles.centerBox}>
                <Text style={styles.emptyText}>暂无登录设备</Text>
              </View>
            ) : (
              sessions.map(session => {
                const isCurrent = session.id === currentId;
                return (
                  <View key={session.id} style={styles.sessionCard}>
                    <View style={styles.sessionHeader}>
                      <Icon
                        name={isCurrent ? 'smartphone' : 'devices'}
                        size={22}
                        color={theme.colors.primary}
                      />
                      <Text style={styles.deviceName} numberOfLines={2}>
                        {session.device || '未知设备'}
                      </Text>
                      {isCurrent && (
                        <View style={styles.currentBadge}>
                          <Text style={styles.currentBadgeText}>当前设备</Text>
                        </View>
                      )}
                    </View>
                    {!!session.ip && (
                      <Text style={styles.sessionMeta}>IP：{session.ip}</Text>
                    )}
                    <Text style={styles.sessionMeta}>
                      登录时间：{formatSessionTime(session.created_at)}
                    </Text>
                    <Text style={styles.sessionMeta}>
                      到期时间：{formatSessionTime(session.expires_at)}
                    </Text>
                    <TouchableOpacity
                      style={[styles.revokeRowButton, busy && styles.disabled]}
                      onPress={() => handleRevokePress(session)}
                      disabled={busy}
                    >
                      <Text style={styles.revokeRowText}>下线</Text>
                    </TouchableOpacity>
                  </View>
                );
              })
            )}

            {sessions.length > 0 && (
              <>
                <TouchableOpacity
                  style={[styles.actionButton, busy && styles.disabled]}
                  onPress={handleLogoutOthers}
                  disabled={busy}
                >
                  <Icon name="logout" size={20} color={theme.colors.status.error} />
                  <Text style={styles.actionButtonText}>退出其他设备</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionButton, busy && styles.disabled]}
                  onPress={confirmLogoutAll}
                  disabled={busy}
                >
                  <Icon name="logout" size={20} color={theme.colors.status.error} />
                  <Text style={styles.actionButtonText}>退出全部设备</Text>
                </TouchableOpacity>
              </>
            )}
          </>
        )}
      </ScrollView>

      {confirmConfig && (
        <ConfirmDialog
          visible
          {...confirmConfig}
          onRequestClose={() => setConfirmConfig(null)}
        />
      )}

      {busy && (
        <View style={styles.busyOverlay} pointerEvents="auto">
          <ActivityIndicator size="large" color={theme.colors.primary} />
        </View>
      )}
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
  sectionHint: {
    fontSize: 13,
    color: theme.colors.text.placeholder,
    marginBottom: 12,
    lineHeight: 20,
  },
  centerBox: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  emptyText: {
    fontSize: 15,
    color: theme.colors.text.placeholder,
  },
  errorText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
    marginBottom: 16,
    textAlign: 'center',
  },
  retryButton: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 20,
    backgroundColor: theme.colors.primary,
  },
  retryButtonText: {
    fontSize: 15,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  sessionCard: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  sessionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 10,
  },
  deviceName: {
    flex: 1,
    fontSize: 15,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginLeft: 8,
  },
  currentBadge: {
    marginLeft: 8,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: theme.colors.primary,
  },
  currentBadgeText: {
    fontSize: 11,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  sessionMeta: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    lineHeight: 20,
  },
  revokeRowButton: {
    alignSelf: 'flex-end',
    marginTop: 10,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: theme.colors.status.error,
  },
  revokeRowText: {
    fontSize: 13,
    color: theme.colors.status.error,
    fontWeight: '600',
  },
  actionButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.paper,
    paddingVertical: 16,
    borderRadius: 12,
    marginTop: 8,
  },
  actionButtonText: {
    fontSize: 16,
    color: theme.colors.status.error,
    marginLeft: 8,
    fontWeight: '500',
  },
  disabled: {
    opacity: 0.5,
  },
  busyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.4)',
  },
});

export default Sessions;
