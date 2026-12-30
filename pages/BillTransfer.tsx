import React, { useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as DocumentPicker from 'expo-document-picker';
import * as Sharing from 'expo-sharing';
import { theme } from '@/theme';
import { RootStackParamList } from '../types/navigation';
import type {
  ExportFormat,
  ImportPreviewData,
  ImportResultData,
  ImportStrategy,
  PickedCsvFile,
  TransferField,
  TransferMapping,
} from '../types/bill';
import { useBook } from '../context/BookContext';
import { exportBills, importBills, previewBillImport } from '../services/billTransfer';
import {
  IMPORT_STRATEGY_OPTIONS,
  TRANSFER_FIELD_LABELS,
  TRANSFER_FIELDS,
  formatImportSummary,
  getMissingRequiredFields,
  getTransferErrorMessage,
  validateExportRange,
} from '../utils/billTransfer';
import { clearAllUserBillMonthCaches } from '../utils/storage';
import { billRefreshBus } from '../utils/refreshBus';

const BillTransfer = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { currentBookId, currentBookName } = useBook();

  const [activeTab, setActiveTab] = useState<'import' | 'export'>('import');

  const [file, setFile] = useState<PickedCsvFile | null>(null);
  const [previewData, setPreviewData] = useState<ImportPreviewData | null>(null);
  const [mapping, setMapping] = useState<TransferMapping>({});
  const [previewDirty, setPreviewDirty] = useState(false);
  const [expandedField, setExpandedField] = useState<TransferField | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const previewInFlightRef = useRef(false);
  const [strategy, setStrategy] = useState<ImportStrategy>('allow');
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResultData | null>(null);

  const [exportFormat, setExportFormat] = useState<ExportFormat>('csv');
  const [startText, setStartText] = useState('');
  const [endText, setEndText] = useState('');
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportResult, setExportResult] = useState<{ uri: string; filename: string; count: number | null } | null>(null);

  const runPreview = async (targetFile: PickedCsvFile, targetMapping?: TransferMapping) => {
    if (previewInFlightRef.current) return;
    previewInFlightRef.current = true;
    setPreviewing(true);
    setImportError(null);
    try {
      const data =
        targetMapping === undefined
          ? await previewBillImport({ file: targetFile, bookId: currentBookId })
          : await previewBillImport({ file: targetFile, mapping: targetMapping, bookId: currentBookId });
      setPreviewData(data);
      setMapping(data.mapping || targetMapping || {});
      setPreviewDirty(false);
      setResult(null);
    } catch (err) {
      setImportError(getTransferErrorMessage(err, '解析文件失败'));
    } finally {
      previewInFlightRef.current = false;
      setPreviewing(false);
    }
  };

  const handlePickFile = async () => {
    if (previewing || importing) return;
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/vnd.ms-excel'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (res.canceled || !res.assets || res.assets.length === 0) return;
      const asset = res.assets[0];
      const picked: PickedCsvFile = {
        uri: asset.uri,
        name: asset.name,
        type: asset.mimeType || 'text/csv',
      };
      setFile(picked);
      setPreviewData(null);
      setMapping({});
      setPreviewDirty(false);
      setExpandedField(null);
      setResult(null);
      setImportError(null);
      await runPreview(picked, undefined);
    } catch (err) {
      setImportError(getTransferErrorMessage(err, '解析文件失败'));
    }
  };

  const handleSelectMapping = (field: TransferField, header: string | null) => {
    setMapping(prev => {
      const next = { ...prev };
      if (header === null) {
        delete next[field];
      } else {
        next[field] = header;
      }
      return next;
    });
    setExpandedField(null);
    setPreviewDirty(true);
    setResult(null);
  };

  const missingFields = getMissingRequiredFields(mapping);
  const importDisabled =
    !file ||
    !previewData ||
    importing ||
    previewing ||
    missingFields.length > 0 ||
    previewData.valid === 0;

  const handleStartImport = async () => {
    if (importDisabled || !file || !previewData) return;
    setImporting(true);
    setImportError(null);
    try {
      const importResult = await importBills({
        file,
        mapping,
        strategy,
        bookId: currentBookId,
      });
      setResult(importResult);
      if (importResult.imported > 0 || importResult.updated > 0) {
        try {
          await clearAllUserBillMonthCaches();
        } finally {
          billRefreshBus.notify();
        }
      }
    } catch (err) {
      setImportError(getTransferErrorMessage(err, '导入失败'));
    } finally {
      setImporting(false);
    }
  };

  const resetImportState = () => {
    setFile(null);
    setPreviewData(null);
    setMapping({});
    setPreviewDirty(false);
    setExpandedField(null);
    setStrategy('allow');
    setImportError(null);
    setResult(null);
  };

  const handleExport = async () => {
    if (exporting) return;
    const range = validateExportRange(startText, endText);
    if (range.error) {
      setExportError(range.error);
      setExportResult(null);
      return;
    }
    setExporting(true);
    setExportError(null);
    setExportResult(null);
    try {
      const exported = await exportBills({
        format: exportFormat,
        start: range.start,
        end: range.end,
        book_id: currentBookId,
      });
      if (await Sharing.isAvailableAsync()) {
        await Sharing.shareAsync(exported.uri, {
          mimeType: exported.mimeType,
          dialogTitle: '导出账单',
          UTI: exportFormat === 'csv' ? 'public.comma-separated-values-text' : 'org.openxmlformats.spreadsheetml.sheet',
        });
      } else {
        Alert.alert('导出成功', `文件已保存到：${exported.uri}`);
      }
      setExportResult({ uri: exported.uri, filename: exported.filename, count: exported.count });
    } catch (err) {
      setExportError(getTransferErrorMessage(err, '导出失败'));
    } finally {
      setExporting(false);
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
        <Text style={styles.headerTitle}>导入导出</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.contentContainer}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={styles.bookHint}>{`当前账本：${currentBookName}`}</Text>

        <View style={styles.tabBar}>
          <TouchableOpacity
            style={[styles.tabButton, activeTab === 'import' && styles.tabButtonActive]}
            onPress={() => setActiveTab('import')}
          >
            <Text style={[styles.tabText, activeTab === 'import' && styles.tabTextActive]}>导入</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabButton, activeTab === 'export' && styles.tabButtonActive]}
            onPress={() => setActiveTab('export')}
          >
            <Text style={[styles.tabText, activeTab === 'export' && styles.tabTextActive]}>导出</Text>
          </TouchableOpacity>
        </View>

        {activeTab === 'import' ? (
          <>
            <TouchableOpacity
              style={[styles.primaryButton, (previewing || importing) && styles.disabled]}
              onPress={handlePickFile}
              disabled={previewing || importing}
            >
              {previewing ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
              <Text style={styles.primaryButtonText}>选择 CSV 文件</Text>
            </TouchableOpacity>

            {importError ? <Text style={styles.errorText}>{importError}</Text> : null}

            {file && !previewData && !previewing ? (
              <TouchableOpacity
                style={styles.secondaryButton}
                onPress={() => {
                  if (file) {
                    runPreview(file, undefined);
                  }
                }}
              >
                <Text style={styles.secondaryButtonText}>重试解析</Text>
              </TouchableOpacity>
            ) : null}

            {previewData ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>导入预览</Text>
                <Text style={styles.bodyText}>
                  {`共 ${previewData.total} 行，有效 ${previewData.valid} 行，无效 ${previewData.invalid} 行`}
                </Text>

                <Text style={styles.subTitle}>字段映射（点击字段调整）</Text>
                {TRANSFER_FIELDS.map(field => (
                  <View key={field} style={styles.mappingItem}>
                    <TouchableOpacity
                      style={styles.mappingRow}
                      onPress={() => setExpandedField(prev => (prev === field ? null : field))}
                    >
                      <Text style={styles.bodyText}>
                        {`${TRANSFER_FIELD_LABELS[field]} → ${mapping[field] || '未映射'}`}
                      </Text>
                      <Icon name="expand-more" size={20} color={theme.colors.text.placeholder} />
                    </TouchableOpacity>
                    {expandedField === field ? (
                      <View style={styles.mappingOptions}>
                        <TouchableOpacity
                          style={styles.mappingOption}
                          onPress={() => handleSelectMapping(field, null)}
                        >
                          <Text style={styles.mappingOptionText}>不映射</Text>
                        </TouchableOpacity>
                        {(previewData.headers || []).map((header, index) => (
                          <TouchableOpacity
                            key={`${field}-${header}-${index}`}
                            style={styles.mappingOption}
                            onPress={() => handleSelectMapping(field, header)}
                          >
                            <Text style={styles.mappingOptionText}>{header}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    ) : null}
                  </View>
                ))}

                {previewDirty ? (
                  <TouchableOpacity
                    style={[styles.secondaryButton, previewing && styles.disabled]}
                    onPress={() => {
                      if (file) {
                        runPreview(file, mapping);
                      }
                    }}
                    disabled={previewing}
                  >
                    <Text style={styles.secondaryButtonText}>更新预览</Text>
                  </TouchableOpacity>
                ) : null}

                {missingFields.length > 0 ? (
                  <Text style={styles.errorText}>
                    {`缺少必要列：${missingFields.map(field => TRANSFER_FIELD_LABELS[field]).join('、')}`}
                  </Text>
                ) : null}

                {previewData.unmappedHeaders && previewData.unmappedHeaders.length > 0 ? (
                  <Text style={styles.hintText}>
                    {`未识别的列：${previewData.unmappedHeaders.join('、')}`}
                  </Text>
                ) : null}

                {previewData.sample && previewData.sample.length > 0 ? (
                  <View style={styles.listBlock}>
                    <Text style={styles.subTitle}>样例数据（前 5 条）</Text>
                    {previewData.sample.slice(0, 5).map(item => (
                      <Text key={`sample-${item.row}`} style={styles.listText}>
                        {`${item.date}｜${item.type_name}｜${item.amount}｜${Number(item.pay_type) === 1 ? '支出' : '收入'}｜${item.remark}`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {previewData.errors && previewData.errors.length > 0 ? (
                  <View style={styles.listBlock}>
                    <Text style={styles.subTitle}>错误行</Text>
                    {previewData.errors.slice(0, 5).map(item => (
                      <Text key={`error-${item.row}`} style={styles.listText}>
                        {`第 ${item.row} 行：${(item.reasons || []).join('、')}`}
                      </Text>
                    ))}
                    {typeof previewData.errorCount === 'number' ? (
                      <Text style={styles.hintText}>{`错误总数：${previewData.errorCount}`}</Text>
                    ) : null}
                  </View>
                ) : null}

                <Text style={styles.subTitle}>冲突策略</Text>
                {IMPORT_STRATEGY_OPTIONS.map(option => {
                  const selected = strategy === option.value;
                  return (
                    <TouchableOpacity
                      key={option.value}
                      style={[styles.strategyRow, selected && styles.strategyRowSelected]}
                      onPress={() => setStrategy(option.value)}
                      disabled={importing}
                    >
                      <View style={styles.strategyTextWrap}>
                        <Text style={styles.bodyText}>{option.label}</Text>
                        <Text style={styles.hintText}>{option.description}</Text>
                      </View>
                      {selected ? <Icon name="check-circle" size={20} color={theme.colors.primary} /> : null}
                    </TouchableOpacity>
                  );
                })}

                <TouchableOpacity
                  style={[styles.primaryButton, importDisabled && styles.disabled]}
                  onPress={handleStartImport}
                  disabled={importDisabled}
                >
                  {importing ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
                  <Text style={styles.primaryButtonText}>开始导入</Text>
                </TouchableOpacity>
              </View>
            ) : null}

            {result ? (
              <View style={styles.card}>
                <Text style={styles.sectionTitle}>导入结果</Text>
                <Text style={styles.bodyText}>{formatImportSummary(result)}</Text>

                {result.errors && result.errors.length > 0 ? (
                  <View style={styles.listBlock}>
                    <Text style={styles.subTitle}>错误明细</Text>
                    {result.errors.slice(0, 5).map(item => (
                      <Text key={`result-error-${item.row}`} style={styles.listText}>
                        {`第 ${item.row} 行：${(item.reasons || []).join('、')}`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {result.conflicts && result.conflicts.length > 0 ? (
                  <View style={styles.listBlock}>
                    <Text style={styles.subTitle}>冲突明细</Text>
                    {result.conflicts.slice(0, 5).map(item => (
                      <Text key={`result-conflict-${item.row}`} style={styles.listText}>
                        {`第 ${item.row} 行：${(item.reasons || []).join('、')}`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                <View style={styles.resultActions}>
                  <TouchableOpacity style={styles.secondaryButton} onPress={resetImportState}>
                    <Text style={styles.secondaryButtonText}>再选一个文件</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.primaryButton, styles.resultDoneButton]}
                    onPress={() => navigation.goBack()}
                  >
                    <Text style={styles.primaryButtonText}>完成</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </>
        ) : (
          <View style={styles.card}>
            <Text style={styles.sectionTitle}>导出账单</Text>
            <Text style={styles.subTitle}>导出格式</Text>
            <View style={styles.formatRow}>
              {(['csv', 'xlsx'] as ExportFormat[]).map(format => {
                const selected = exportFormat === format;
                return (
                  <TouchableOpacity
                    key={format}
                    style={[styles.formatButton, selected && styles.formatButtonSelected]}
                    onPress={() => setExportFormat(format)}
                    disabled={exporting}
                  >
                    <Text style={[styles.bodyText, selected && styles.formatTextSelected]}>{format}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={styles.subTitle}>时间范围（留空导出全部）</Text>
            <TextInput
              style={styles.input}
              placeholder="开始日期 YYYY-MM-DD"
              placeholderTextColor={theme.colors.text.placeholder}
              value={startText}
              onChangeText={text => setStartText(text)}
              maxLength={10}
              autoCapitalize="none"
            />
            <TextInput
              style={styles.input}
              placeholder="结束日期 YYYY-MM-DD"
              placeholderTextColor={theme.colors.text.placeholder}
              value={endText}
              onChangeText={text => setEndText(text)}
              maxLength={10}
              autoCapitalize="none"
            />

            {exportError ? <Text style={styles.errorText}>{exportError}</Text> : null}

            <TouchableOpacity
              style={[styles.primaryButton, exporting && styles.disabled]}
              onPress={handleExport}
              disabled={exporting}
            >
              {exporting ? <ActivityIndicator size="small" color={theme.colors.text.inverse} /> : null}
              <Text style={styles.primaryButtonText}>导出</Text>
            </TouchableOpacity>

            {exportResult ? (
              <View style={styles.exportResultBox}>
                <Text style={styles.bodyText}>{`已导出：${exportResult.filename}`}</Text>
                {exportResult.count !== null ? (
                  <Text style={styles.hintText}>{`导出条数：${exportResult.count}`}</Text>
                ) : null}
              </View>
            ) : null}
          </View>
        )}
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
  bookHint: {
    fontSize: 14,
    color: theme.colors.text.secondary,
    marginBottom: 12,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: theme.colors.background.neutral,
    borderRadius: 12,
    padding: 4,
    marginBottom: 16,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 10,
    alignItems: 'center',
  },
  tabButtonActive: {
    backgroundColor: theme.colors.background.paper,
  },
  tabText: {
    fontSize: 15,
    fontWeight: '600',
    color: theme.colors.text.secondary,
  },
  tabTextActive: {
    color: theme.colors.primary,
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
  mappingItem: {
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  mappingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 10,
  },
  mappingOptions: {
    backgroundColor: theme.colors.background.neutral,
    borderRadius: 8,
    marginBottom: 8,
    paddingHorizontal: 10,
  },
  mappingOption: {
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border,
  },
  mappingOptionText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
  },
  listBlock: {
    marginTop: 4,
  },
  listText: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    lineHeight: 22,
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
  resultActions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 8,
  },
  resultDoneButton: {
    flex: 1,
    marginTop: 12,
  },
  formatRow: {
    flexDirection: 'row',
    gap: 10,
  },
  formatButton: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  formatButtonSelected: {
    borderColor: theme.colors.primary,
    backgroundColor: theme.colors.background.default,
  },
  formatTextSelected: {
    color: theme.colors.primary,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14,
    color: theme.colors.text.primary,
    backgroundColor: theme.colors.background.paper,
    marginBottom: 10,
  },
  exportResultBox: {
    marginTop: 12,
  },
});

export default BillTransfer;
