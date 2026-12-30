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
import type { TrashBill } from '../types/bill';
import { useBook } from '../context/BookContext';
import ConfirmDialog, { ConfirmDialogConfig } from '../components/ConfirmDialog';
import BillConflictDialog from '../components/BillConflictDialog';
import { getApiBusinessErrorCode } from '../request';
import { extractConflictCurrent, formatBillSnapshot } from '../utils/billConflict';
import { showToast } from '../utils/toast';
import { billRefreshBus } from '../utils/refreshBus';
import {
  TRASH_PAGE_SIZE,
  getTrashList,
  restoreBill,
  purgeBill,
} from '../services/bill';
import {
  TRASH_RETENTION_DAYS,
  formatTrashBillDate,
  formatTrashError,
  formatTrashTime,
  getTrashRemainingDays,
  isTrashBusinessError,
} from '../utils/trash';

const Trash = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { currentBookId, currentBookName } = useBook();

  const [items, setItems] = useState<TrashBill[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmConfig, setConfirmConfig] = useState<ConfirmDialogConfig | null>(null);
  const [restoreConflict, setRestoreConflict] = useState<{ bill: TrashBill; current: any } | null>(null);

  // 重新加载第一页（恢复/彻底删除/切换账本后调用）
  const loadTrash = useCallback(async () => {
    try {
      const res = await getTrashList({
        page: 1,
        page_size: TRASH_PAGE_SIZE,
        book_id: currentBookId,
      });
      setItems(res.list);
      setTotal(res.total);
      setPage(1);
      setError(null);
    } catch (err) {
      setError(formatTrashError(err, '加载回收站失败'));
    }
  }, [currentBookId]);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    (async () => {
      await loadTrash();
      if (mounted) setLoading(false);
    })();
    return () => {
      mounted = false;
    };
  }, [loadTrash]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadTrash();
    setRefreshing(false);
  };

  const retryLoad = async () => {
    setLoading(true);
    await loadTrash();
    setLoading(false);
  };

  const handleLoadMore = async () => {
    if (loadingMore || busy) return;
    setLoadingMore(true);
    try {
      const nextPage = page + 1;
      const res = await getTrashList({
        page: nextPage,
        page_size: TRASH_PAGE_SIZE,
        book_id: currentBookId,
      });
      setItems(prev => [...prev, ...res.list]);
      setTotal(res.total);
      setPage(nextPage);
    } catch (err) {
      Alert.alert('提示', formatTrashError(err, '加载更多失败，请重试'));
    } finally {
      setLoadingMore(false);
    }
  };

  const performRestore = async (bill: TrashBill) => {
    if (busy) return;
    setBusy(true);
    try {
      await restoreBill(bill.id, bill.version);
      showToast('账单已恢复');
      // 通知账单列表刷新，恢复后的账单回到所属月份列表
      billRefreshBus.notify();
      await loadTrash();
    } catch (err) {
      if (isTrashBusinessError(err, 409) || getApiBusinessErrorCode(err) === 409) {
        setRestoreConflict({ bill, current: extractConflictCurrent(err) });
        return;
      }
      Alert.alert('提示', formatTrashError(err, '恢复失败，请重试'));
      // 410 超过保留期 / 404 已被清理或恢复：刷新列表剔除失效项
      if (isTrashBusinessError(err, 410) || isTrashBusinessError(err, 404)) {
        await loadTrash();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreUseServer = () => {
    setRestoreConflict(null);
    loadTrash();
  };

  const handleRestoreOverride = async () => {
    const conflict = restoreConflict;
    if (!conflict || busy) return;
    setRestoreConflict(null);
    setBusy(true);
    try {
      await restoreBill(conflict.bill.id, conflict.current?.version);
      showToast('账单已恢复');
      billRefreshBus.notify();
      await loadTrash();
    } catch (err) {
      if (isTrashBusinessError(err, 409) || getApiBusinessErrorCode(err) === 409) {
        setRestoreConflict({ bill: conflict.bill, current: extractConflictCurrent(err) });
        return;
      }
      Alert.alert('提示', formatTrashError(err, '恢复失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const performPurge = async (bill: TrashBill) => {
    if (busy) return;
    setBusy(true);
    try {
      await purgeBill(bill.id);
      showToast('账单已彻底删除');
      await loadTrash();
    } catch (err) {
      Alert.alert('提示', formatTrashError(err, '彻底删除失败，请重试'));
      // 400 仅回收站中账单可彻底删除（已恢复）/ 404 不存在：刷新列表
      if (isTrashBusinessError(err, 400) || isTrashBusinessError(err, 404)) {
        await loadTrash();
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePurgePress = (bill: TrashBill) => {
    const amountValue = Math.abs(Number(bill.amount) || 0).toFixed(2);
    setConfirmConfig({
      title: '彻底删除账单',
      message: `确定彻底删除「${bill.type_name || '未分类'} ¥${amountValue}」吗？彻底删除后无法恢复。`,
      cancelText: '取消',
      confirmText: '彻底删除',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performPurge(bill);
      },
    });
  };

  const renderBillCard = (bill: TrashBill) => {
    const amountValue = Math.abs(Number(bill.amount) || 0);
    const isExpense = Number(bill.pay_type) === 1;
    const amountText = `${isExpense ? '-' : '+'}¥${amountValue.toFixed(2)}`;
    const remainingDays = getTrashRemainingDays(bill);

    return (
      <View key={bill.id} style={styles.billCard}>
        <View style={styles.billHeader}>
          <View style={styles.billTitleRow}>
            <Icon name="receipt-long" size={22} color={theme.colors.primary} />
            <Text style={styles.billType} numberOfLines={1}>
              {bill.type_name || '未分类'}
            </Text>
          </View>
          <Text style={[styles.billAmount, isExpense ? styles.expenseAmount : styles.incomeAmount]}>
            {amountText}
          </Text>
        </View>

        {!!bill.remark && (
          <Text style={styles.billRemark} numberOfLines={2}>
            {bill.remark}
          </Text>
        )}
        <Text style={styles.billMeta}>账单日期：{formatTrashBillDate(bill.date)}</Text>
        <Text style={styles.billMeta}>删除时间：{formatTrashTime(bill.deleted_at)}</Text>

        <View style={styles.billFooter}>
          <View style={styles.expireBadge}>
            <Text style={styles.expireBadgeText}>
              {remainingDays == null ? '保留期内有效' : `剩余 ${remainingDays} 天`}
            </Text>
          </View>
          <View style={styles.billActions}>
            <TouchableOpacity
              style={[styles.actionChip, busy && styles.disabled]}
              onPress={() => performRestore(bill)}
              disabled={busy}
            >
              <Text style={styles.restoreChipText}>恢复</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.actionChip, styles.dangerChip, busy && styles.disabled]}
              onPress={() => handlePurgePress(bill)}
              disabled={busy}
            >
              <Text style={styles.dangerChipText}>彻底删除</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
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
        <Text style={styles.headerTitle}>回收站</Text>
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
              {`已删除的账单保留 ${TRASH_RETENTION_DAYS} 天，到期后将自动清理。当前账本：${currentBookName}`}
            </Text>

            {items.length === 0 ? (
              <View style={styles.centerBox}>
                <Text style={styles.emptyText}>回收站暂无已删除账单</Text>
              </View>
            ) : (
              items.map(renderBillCard)
            )}

            {items.length > 0 && items.length < total && (
              <TouchableOpacity
                style={[styles.loadMoreButton, (loadingMore || busy) && styles.disabled]}
                onPress={handleLoadMore}
                disabled={loadingMore || busy}
              >
                <Text style={styles.loadMoreText}>
                  {loadingMore ? '加载中…' : `加载更多（已显示 ${items.length} / ${total}）`}
                </Text>
              </TouchableOpacity>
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

      {restoreConflict && (
        <BillConflictDialog
          visible
          actionLabel="恢复账单"
          localSummary={formatBillSnapshot(restoreConflict.bill)}
          current={restoreConflict.current}
          onUseServer={handleRestoreUseServer}
          onOverride={handleRestoreOverride}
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
  billCard: {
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
  billHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  billTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    marginRight: 12,
  },
  billType: {
    flexShrink: 1,
    fontSize: 15,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginLeft: 8,
  },
  billAmount: {
    fontSize: 16,
    fontWeight: '700',
  },
  expenseAmount: {
    color: theme.colors.text.primary,
  },
  incomeAmount: {
    color: theme.colors.status.success,
  },
  billRemark: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    lineHeight: 20,
    marginBottom: 4,
  },
  billMeta: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    lineHeight: 20,
  },
  billFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 12,
  },
  expireBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
    backgroundColor: '#FFF4E5',
  },
  expireBadgeText: {
    fontSize: 12,
    color: '#8A4B00',
    fontWeight: '600',
  },
  billActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  actionChip: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: theme.colors.background.neutral,
  },
  restoreChipText: {
    fontSize: 13,
    color: theme.colors.primary,
    fontWeight: '600',
  },
  dangerChip: {
    borderWidth: 1,
    borderColor: theme.colors.status.error,
    backgroundColor: 'transparent',
  },
  dangerChipText: {
    fontSize: 13,
    color: theme.colors.status.error,
    fontWeight: '600',
  },
  loadMoreButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.background.paper,
    marginTop: 4,
  },
  loadMoreText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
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

export default Trash;
