import React, { useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { theme } from '@/theme';
import { RootStackParamList } from '../types/navigation';
import type { BackupPayload, RestoreStrategy, RestoreSummary } from '../types/backup';
import { useBook } from '../context/BookContext';
import { useCategory } from '../context/CategoryContext';
import { exportBackup, restoreBackup } from '../services/backup';
import {
  RESTORE_STRATEGY_OPTIONS,
  buildBackupFilename,
  describeBackupSummary,
  formatRestoreSummary,
  getBackupErrorMessage,
  parseBackupFile,
} from '../utils/backup';
import {
  clearAllBudgetCaches,
  clearAllUserBillMonthCaches,
  clearUserCategoriesCache,
  getActiveAccount,
} from '../utils/storage';
import { billRefreshBus } from '../utils/refreshBus';

const BackupRestore = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { refreshBooks } = useBook();
  const { refreshCategories } = useCategory();

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<{
    filename: string;
    payload: BackupPayload;
  } | null>(null);

  const [picking, setPicking] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [picked, setPicked] = useState<{ name: string; uri: string } | null>(null);
  const [backup, setBackup] = useState<BackupPayload | null>(null);
  const [strategy, setStrategy] = useState<RestoreStrategy>('skip');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [confirmVisible, setConfirmVisible] = useState(false);
  const [result, setResult] = useState<RestoreSummary | null>(null);

  const selectedStrategyLabel =
    RESTORE_STRATEGY_OPTIONS.find(option => option.value === strategy)?.label || '';

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    setExportResult(null);
    try {
      const payload = await exportBackup();
      const filename = buildBackupFilename();
      const targetUri = `${FileSystem.cacheDirectory}${filename}`;
      await FileSystem.writeAsStringAsync(targetUri, JSON.stringify(payload));
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(targetUri, {
          mimeType: 'application/json',
          dialogTitle: '导出数据备份',
          UTI: 'public.json',
        });
      } else {
        Alert.alert('导出成功', `文件已保存到：${targetUri}`);
      }
      setExportResult({ filename, payload });
    } catch (err) {
      setExportError(getBackupErrorMessage(err, '导出备份失败'));
    } finally {
      setExporting(false);
    }
  };

  const handlePickBackup = async () => {
    if (picking || restoring) return;
    setPicking(true);
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['application/json', 'text/json', 'text/plain'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets || res.assets.length === 0) return;
      const asset = res.assets[0];
      const text = await FileSystem.readAsStringAsync(asset.uri);
      const parsed = parseBackupFile(text);
      if (parsed.error || !parsed.payload) {
        setRestoreError(parsed.error || '读取备份文件失败');
        setPicked(null);
        setBackup(null);
        setResult(null);
        setConfirmVisible(false);
        return;
      }
      setPicked({ name: asset.name, uri: asset.uri });
      setBackup(parsed.payload);
      setStrategy('skip');
      setResult(null);
      setConfirmVisible(false);
      setRestoreError(null);
    } catch (err) {
      setRestoreError(getBackupErrorMessage(err, '读取备份文件失败'));
      setPicked(null);
      setBackup(null);
      setResult(null);
      setConfirmVisible(false);
    } finally {
      setPicking(false);
    }
  };

  const handleStartRestore = () => {
    if (!backup || restoring) return;
    setRestoreError(null);
    setConfirmVisible(true);
  };

  const handleConfirmRestore = async () => {
    if (!backup || restoring) return;
    setRestoring(true);
    setRestoreError(null);
    try {
      const summary = await restoreBackup(backup, strategy);

      try {
        await clearAllUserBillMonthCaches();
      } catch (err) {
        console.warn('清理账单缓存失败', err);
      }
      try {
        const account = await getActiveAccount();
        await clearUserCategoriesCache(account);
      } catch (err) {
        console.warn('清理分类缓存失败', err);
      }
      try {
        await clearAllBudgetCaches();
      } catch (err) {
        console.warn('清理预算缓存失败', err);
      }
      try {
        await refreshBooks();
      } catch (err) {
        console.warn('刷新账本失败', err);
      }
      try {
        await refreshCategories();
      } catch (err) {
        console.warn('刷新分类失败', err);
      }
      try {
        billRefreshBus.notify();
      } catch (err) {
        console.warn('通知账单刷新失败', err);
      }

      setResult(summary);
      setConfirmVisible(false);
      setRestoreError(null);
    } catch (err) {
      setRestoreError(getBackupErrorMessage(err, '恢复失败'));
    } finally {
      setRestoring(false);
    }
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
        <Text style={styles.headerTitle}>备份与恢复</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.contentContainer}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>导出备份</Text>
          <Text style={styles.bodyText}>
            导出当前账号的账本、分类、账单、预算与配置数据为 JSON 备份文件，可用于在新设备或误操作后恢复。
          </Text>

          {exportError ? <Text style={styles.errorText}>{exportError}</Text> : null}

          <TouchableOpacity
            style={[styles.primaryButton, exporting && styles.disabled]}
            onPress={handleExport}
            disabled={exporting}
          >
            {exporting ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
            <Text style={styles.primaryButtonText}>导出备份文件</Text>
          </TouchableOpacity>

          {exportResult ? (
            <View style={styles.exportResultBox}>
              <Text style={styles.bodyText}>{`文件名：${exportResult.filename}`}</Text>
              <Text style={styles.bodyText}>{`备份导出时间：${exportResult.payload.exportedAt || '-'}`}</Text>
              <Text style={styles.hintText}>{describeBackupSummary(exportResult.payload)}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>从备份恢复</Text>
          <Text style={styles.bodyText}>
            选择之前导出的 JSON 备份文件，向当前账号合并写入数据（不会删除现有数据）。
          </Text>

          <TouchableOpacity
            style={[styles.primaryButton, (picking || restoring) && styles.disabled]}
            onPress={handlePickBackup}
            disabled={picking || restoring}
          >
            {picking ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
            <Text style={styles.primaryButtonText}>选择备份文件</Text>
          </TouchableOpacity>

          {restoreError ? <Text style={styles.errorText}>{restoreError}</Text> : null}

          {picked && backup ? (
            <View style={styles.previewBox}>
              <Text style={styles.subTitle}>备份预览</Text>
              <Text style={styles.bodyText}>{`文件名：${picked.name}`}</Text>
              <Text style={styles.bodyText}>{`备份导出时间：${backup.exportedAt || '未记录'}`}</Text>
              <Text style={styles.hintText}>{describeBackupSummary(backup)}</Text>
            </View>
          ) : null}

          <Text style={styles.subTitle}>冲突策略</Text>
          {RESTORE_STRATEGY_OPTIONS.map(option => {
            const selected = strategy === option.value;
            return (
              <TouchableOpacity
                key={option.value}
                style={[styles.strategyRow, selected && styles.strategyRowSelected]}
                onPress={() => setStrategy(option.value)}
                disabled={restoring}
              >
                <View style={styles.strategyTextWrap}>
                  <Text style={styles.bodyText}>{option.label}</Text>
                  <Text style={styles.hintText}>{option.description}</Text>
                </View>
                {selected ? <Icon name="check-circle" size={20} color={theme.colors.primary} /> : null}
              </TouchableOpacity>
            );
          })}

          {strategy === 'overwrite' ? (
            <Text style={styles.warningText}>覆盖策略会用备份内容替换同一条记录，请谨慎选择。</Text>
          ) : null}

          <TouchableOpacity
            style={[styles.primaryButton, (!backup || restoring) && styles.disabled]}
            onPress={handleStartRestore}
            disabled={!backup || restoring}
          >
            <Text style={styles.primaryButtonText}>开始恢复</Text>
          </TouchableOpacity>

          {confirmVisible ? (
            <View style={styles.confirmBox}>
              <Text style={styles.confirmText}>
                {`确认要从该备份恢复数据吗？恢复会向当前账号合并写入，不会删除现有数据。当前策略：${selectedStrategyLabel}。`}
              </Text>
              <View style={styles.confirmActions}>
                <TouchableOpacity
                  style={[styles.secondaryButton, styles.confirmButton, restoring && styles.disabled]}
                  onPress={() => setConfirmVisible(false)}
                  disabled={restoring}
                >
                  <Text style={styles.secondaryButtonText}>取消</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.primaryButton, styles.confirmButton, restoring && styles.disabled]}
                  onPress={handleConfirmRestore}
                  disabled={restoring}
                >
                  {restoring ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
                  <Text style={styles.primaryButtonText}>确认恢复</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}
        </View>

        {result ? (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>恢复结果</Text>
            {formatRestoreSummary(result).map((line, index) => (
              <Text key={`restore-result-${index}`} style={styles.bodyText}>
                {line}
              </Text>
            ))}
            <Text style={styles.hintText}>本地缓存已清理，数据已刷新</Text>
          </View>
        ) : null}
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
  card: {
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
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginBottom: 10,
  },
  subTitle: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginTop: 14,
    marginBottom: 8,
  },
  bodyText: {
    fontSize: 14,
    color: theme.colors.text.primary,
    lineHeight: 22,
  },
  hintText: {
    fontSize: 13,
    color: theme.colors.text.placeholder,
    lineHeight: 20,
    marginTop: 6,
  },
  errorText: {
    fontSize: 14,
    color: theme.colors.status.error,
    lineHeight: 20,
    marginVertical: 10,
  },
  warningText: {
    fontSize: 13,
    color: theme.colors.status.error,
    lineHeight: 20,
    marginBottom: 8,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 20,
    borderRadius: 12,
    backgroundColor: theme.colors.primary,
    marginTop: 12,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: theme.colors.text.inverse,
  },
  secondaryButton: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: theme.colors.background.neutral,
    marginTop: 12,
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text.primary,
  },
  disabled: {
    opacity: 0.5,
  },
  exportResultBox: {
    marginTop: 12,
  },
  previewBox: {
    marginTop: 4,
  },
  strategyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginBottom: 8,
  },
  strategyRowSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.background.default,
  },
  strategyTextWrap: {
    flex: 1,
    marginRight: 8,
  },
  confirmBox: {
    marginTop: 12,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.background.neutral,
  },
  confirmText: {
    fontSize: 14,
    color: theme.colors.text.primary,
    lineHeight: 22,
  },
  confirmActions: {
    flexDirection: 'row',
    gap: 10,
  },
  confirmButton: {
    flex: 1,
    marginTop: 12,
  },
});

export default BackupRestore;
