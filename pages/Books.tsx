import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  RefreshControl,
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
import { theme } from '@/theme';
import { RootStackParamList } from '../types/navigation';
import { useBook } from '../context/BookContext';
import ConfirmDialog, { ConfirmDialogConfig } from '../components/ConfirmDialog';
import { showToast } from '../utils/toast';
import { billRefreshBus } from '../utils/refreshBus';
import {
  Book,
  DEFAULT_BOOK_ID,
  addBook,
  deleteBook,
  updateBook,
} from '../services/books';

const Books = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { books, currentBookId, refreshBooks, selectBook } = useBook();

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editorVisible, setEditorVisible] = useState(false);
  const [editorMode, setEditorMode] = useState<'add' | 'rename'>('add');
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [nameInput, setNameInput] = useState('');
  const [confirmConfig, setConfirmConfig] = useState<ConfirmDialogConfig | null>(null);

  const loadBooks = useCallback(async () => {
    try {
      await refreshBooks();
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载账本失败');
    }
  }, [refreshBooks]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await loadBooks();
      if (mounted) setLoading(false);
    })();
    return () => {
      mounted = false;
    };
  }, [loadBooks]);

  const onRefresh = async () => {
    setRefreshing(true);
    await loadBooks();
    setRefreshing(false);
  };

  const handleSelect = async (book: Book) => {
    if (busy) return;
    await selectBook(book.id);
    showToast(`已切换到「${book.name}」`);
    navigation.goBack();
  };

  const openAddModal = () => {
    setEditorMode('add');
    setEditingBook(null);
    setNameInput('');
    setEditorVisible(true);
  };

  const openRenameModal = (book: Book) => {
    setEditorMode('rename');
    setEditingBook(book);
    setNameInput(book.name);
    setEditorVisible(true);
  };

  const handleSaveEditor = async () => {
    const name = nameInput.trim();
    if (!name) {
      Alert.alert('提示', '请输入账本名称');
      return;
    }
    if (busy) return;
    setBusy(true);
    try {
      if (editorMode === 'add') {
        await addBook(name);
        setEditorVisible(false);
        await loadBooks();
        showToast(`已创建账本「${name}」`);
      } else if (editingBook) {
        await updateBook(editingBook.id, name);
        setEditorVisible(false);
        await loadBooks();
        showToast('账本已改名');
      }
    } catch (err) {
      Alert.alert('提示', err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const performDelete = async (book: Book) => {
    setBusy(true);
    try {
      const result = await deleteBook(book.id);
      await loadBooks();
      // 账单已迁回默认账本，通知列表页刷新
      billRefreshBus.notify();
      const movedText =
        result.movedBills > 0 ? `，${result.movedBills} 笔账单已移回默认账本` : '';
      Alert.alert('已删除账本', `「${book.name}」已删除${movedText}`);
    } catch (err) {
      Alert.alert('提示', err instanceof Error ? err.message : '删除失败，请重试');
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePress = (book: Book) => {
    setConfirmConfig({
      title: '删除账本',
      message: `确定删除「${book.name}」吗？该账本下的账单将全部移回默认账本。`,
      cancelText: '取消',
      confirmText: '删除',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performDelete(book);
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
        <Text style={styles.headerTitle}>账本管理</Text>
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
        <Text style={styles.sectionHint}>
          点击账本即可切换，账单列表、统计与预算会按当前账本展示。历史账单默认归属「默认账本」，无需迁移。
        </Text>

        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator size="large" color={theme.colors.primary} />
          </View>
        ) : (
          <>
            {!!error && (
              <View style={styles.errorCard}>
                <Text style={styles.errorText}>{error}</Text>
                <TouchableOpacity style={styles.retryButton} onPress={onRefresh}>
                  <Text style={styles.retryButtonText}>重试</Text>
                </TouchableOpacity>
              </View>
            )}

            {books.map(book => {
              const isCurrent = book.id === currentBookId;
              const isDefault = book.id === DEFAULT_BOOK_ID;
              return (
                <View
                  key={book.id}
                  style={[styles.bookCard, isCurrent && styles.bookCardCurrent]}
                >
                  <TouchableOpacity
                    style={styles.bookMain}
                    onPress={() => handleSelect(book)}
                    disabled={busy}
                  >
                    <Icon
                      name={isCurrent ? 'bookmark' : 'menu-book'}
                      size={22}
                      color={theme.colors.primary}
                    />
                    <Text style={styles.bookName} numberOfLines={1}>
                      {book.name}
                    </Text>
                    {isDefault && (
                      <View style={styles.badge}>
                        <Text style={styles.badgeText}>默认</Text>
                      </View>
                    )}
                    {isCurrent && (
                      <View style={[styles.badge, styles.currentBadge]}>
                        <Text style={styles.badgeText}>当前</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                  {!isDefault && (
                    <View style={styles.bookActions}>
                      <TouchableOpacity
                        style={styles.actionChip}
                        onPress={() => openRenameModal(book)}
                        disabled={busy}
                      >
                        <Text style={styles.actionChipText}>改名</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.actionChip, styles.dangerChip]}
                        onPress={() => handleDeletePress(book)}
                        disabled={busy}
                      >
                        <Text style={[styles.actionChipText, styles.dangerChipText]}>删除</Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              );
            })}

            <TouchableOpacity
              style={[styles.addButton, busy && styles.disabled]}
              onPress={openAddModal}
              disabled={busy}
            >
              <Icon name="add" size={20} color={theme.colors.text.inverse} />
              <Text style={styles.addButtonText}>新建账本</Text>
            </TouchableOpacity>
          </>
        )}
      </ScrollView>

      {/* 新建 / 改名弹窗 */}
      <Modal
        transparent
        visible={editorVisible}
        animationType="fade"
        onRequestClose={() => !busy && setEditorVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalPanel}>
            <Text style={styles.modalTitle}>
              {editorMode === 'add' ? '新建账本' : '修改账本名称'}
            </Text>
            <TextInput
              style={styles.input}
              value={nameInput}
              onChangeText={setNameInput}
              placeholder="请输入账本名称"
              placeholderTextColor={theme.colors.text.placeholder}
              maxLength={20}
              autoFocus
              editable={!busy}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnCancel]}
                onPress={() => setEditorVisible(false)}
                disabled={busy}
              >
                <Text style={styles.modalBtnCancelText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, styles.modalBtnPrimary]}
                onPress={handleSaveEditor}
                disabled={busy}
              >
                <Text style={styles.modalBtnPrimaryText}>
                  {busy ? '保存中…' : '保存'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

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
  errorCard: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    alignItems: 'center',
  },
  errorText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
    marginBottom: 10,
    textAlign: 'center',
  },
  retryButton: {
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 18,
    backgroundColor: theme.colors.primary,
  },
  retryButtonText: {
    fontSize: 14,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  bookCard: {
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
  bookCardCurrent: {
    borderWidth: 1,
    borderColor: theme.colors.primary,
  },
  bookMain: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  bookName: {
    flex: 1,
    fontSize: 16,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginLeft: 10,
  },
  badge: {
    marginLeft: 6,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 10,
    backgroundColor: theme.colors.background.neutral,
  },
  currentBadge: {
    backgroundColor: theme.colors.primary,
  },
  badgeText: {
    fontSize: 11,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  bookActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    marginTop: 12,
    gap: 10,
  },
  actionChip: {
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 16,
    backgroundColor: theme.colors.background.neutral,
  },
  actionChipText: {
    fontSize: 13,
    color: theme.colors.text.secondary,
    fontWeight: '600',
  },
  dangerChip: {
    borderWidth: 1,
    borderColor: theme.colors.status.error,
    backgroundColor: 'transparent',
  },
  dangerChipText: {
    color: theme.colors.status.error,
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.primary,
    paddingVertical: 16,
    borderRadius: 12,
    marginTop: 8,
  },
  addButtonText: {
    fontSize: 16,
    color: theme.colors.text.inverse,
    fontWeight: '600',
    marginLeft: 6,
  },
  disabled: {
    opacity: 0.5,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  modalPanel: {
    width: '100%',
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 20,
  },
  modalTitle: {
    fontSize: 17,
    fontWeight: '600',
    color: theme.colors.text.primary,
    textAlign: 'center',
    marginBottom: 16,
  },
  input: {
    height: 48,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    borderRadius: 8,
    backgroundColor: theme.colors.background.neutral,
    paddingHorizontal: 14,
    fontSize: 15,
    color: theme.colors.text.primary,
    marginBottom: 16,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 12,
  },
  modalBtn: {
    flex: 1,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBtnCancel: {
    backgroundColor: theme.colors.background.neutral,
  },
  modalBtnCancelText: {
    fontSize: 15,
    color: theme.colors.text.secondary,
    fontWeight: '500',
  },
  modalBtnPrimary: {
    backgroundColor: theme.colors.primary,
  },
  modalBtnPrimaryText: {
    fontSize: 15,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  busyOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.4)',
  },
});

export default Books;
