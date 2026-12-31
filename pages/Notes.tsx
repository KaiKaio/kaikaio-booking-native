import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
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
import ConfirmDialog, { ConfirmDialogConfig } from '../components/ConfirmDialog';
import NoteConflictDialog from '../components/NoteConflictDialog';
import { showToast } from '../utils/toast';
import { fetchNotes } from '../services/note';
import { getActiveAccount } from '../utils/storage';
import { formatNoteTime, getNoteErrorMessage, normalizeNoteContent } from '../utils/note';
import {
  buildNoteDisplayList,
  enqueueNoteAdd,
  enqueueNoteDelete,
  enqueueNoteUpdate,
  loadNoteOps,
  loadNotesCache,
  performNotesSync,
  resolveNoteConflict,
  saveNotesCache,
} from '../utils/noteOffline';
import type { NoteConflict, NoteDisplayItem, NoteSyncResult } from '../utils/noteOffline';

const Notes = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const [items, setItems] = useState<NoteDisplayItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);

  const [editorVisible, setEditorVisible] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteDisplayItem | null>(null);
  const [input, setInput] = useState('');
  const [confirmConfig, setConfirmConfig] = useState<ConfirmDialogConfig | null>(null);
  const [conflictQueue, setConflictQueue] = useState<NoteConflict[]>([]);
  const accountRef = useRef<string | null>(null);
  const notifiedConflictRef = useRef<Set<string>>(new Set());
  const itemsRef = useRef<NoteDisplayItem[]>([]);

  const applySnapshot = useCallback(async () => {
    const account = accountRef.current;
    if (!account) return;
    const [cache, ops] = await Promise.all([loadNotesCache(account), loadNoteOps(account)]);
    const display = buildNoteDisplayList(cache, ops);
    itemsRef.current = display;
    setItems(display);
    if (ops.some(op => op.status === 'pending' || op.status === 'failed')) {
      setOffline(true);
    }
  }, []);

  const mergeConflicts = useCallback((syncInfo: { conflicts: NoteConflict[] }) => {
    const incoming = (syncInfo?.conflicts || []).filter(
      item => !notifiedConflictRef.current.has(item.clientOpId)
    );
    if (incoming.length === 0) return;
    incoming.forEach(item => notifiedConflictRef.current.add(item.clientOpId));
    setConflictQueue(prev => {
      const queuedIds = new Set(prev.map(item => item.clientOpId));
      const toAdd = incoming.filter(item => !queuedIds.has(item.clientOpId));
      return toAdd.length > 0 ? [...prev, ...toAdd] : prev;
    });
  }, []);

  // 加载本地快照 -> 自动补同步队列 -> 拉取服务端列表并落缓存；网络失败有本地数据时回退缓存
  const loadNotesData = useCallback(
    async (isMounted: () => boolean = () => true) => {
      const account = await getActiveAccount();
      if (!isMounted()) return;
      accountRef.current = account;

      if (account) {
        await applySnapshot();
        if (!isMounted()) return;
        try {
          const syncInfo = await performNotesSync(account);
          if (!isMounted()) return;
          mergeConflicts(syncInfo);
        } catch {
          // 同步异常不阻断后续网络拉取
        }
      }

      try {
        const list = await fetchNotes();
        if (!isMounted()) return;
        setOffline(false);
        setError(null);
        if (account) {
          await saveNotesCache(account, list);
          if (!isMounted()) return;
          await applySnapshot();
        } else {
          itemsRef.current = list;
          setItems(list);
        }
      } catch (err) {
        if (!isMounted()) return;
        const currentAccount = accountRef.current;
        if (currentAccount) {
          const [cache, ops] = await Promise.all([
            loadNotesCache(currentAccount),
            loadNoteOps(currentAccount),
          ]);
          if (!isMounted()) return;
          const display = buildNoteDisplayList(cache, ops);
          const hasLocalData = cache.length > 0 || ops.length > 0;
          if (hasLocalData) {
            itemsRef.current = display;
            setItems(display);
            setOffline(true);
            setError(null);
            return;
          }
        } else if (itemsRef.current.length > 0) {
          setOffline(true);
          setError(null);
          return;
        }
        setOffline(false);
        setError(getNoteErrorMessage(err, '获取笔记列表失败'));
      }
    },
    [applySnapshot, mergeConflicts]
  );

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    loadNotesData(() => mounted)
      .catch(() => undefined)
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [loadNotesData]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        const account = accountRef.current;
        if (!account) return;
        performNotesSync(account)
          .then(syncInfo => {
            mergeConflicts(syncInfo);
            return applySnapshot();
          })
          .catch(() => undefined);
      }
    });
    return () => subscription.remove();
  }, [applySnapshot, mergeConflicts]);

  const retryLoad = async () => {
    setLoading(true);
    try {
      await loadNotesData();
    } finally {
      setLoading(false);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await loadNotesData();
    } finally {
      setRefreshing(false);
    }
  };

  const closeEditor = () => {
    setEditorVisible(false);
    setEditingNote(null);
    setInput('');
  };

  const openAddEditor = () => {
    if (busy) return;
    setEditingNote(null);
    setInput('');
    setEditorVisible(true);
  };

  const openEditEditor = (note: NoteDisplayItem) => {
    if (busy) return;
    setEditingNote(note);
    setInput(note.content);
    setEditorVisible(true);
  };

  const handleSave = async () => {
    const content = normalizeNoteContent(input);
    if (!content || busy) return;
    const account = accountRef.current;
    if (!account) {
      showToast('未登录，请先登录');
      return;
    }

    let enqueued = false;
    setBusy(true);
    try {
      if (editingNote) {
        if (content === editingNote.content) {
          closeEditor();
          return;
        }
        const targetEntityId = editingNote.localId ?? String(editingNote.id);
        if (editingNote.localId) {
          await enqueueNoteUpdate(account, { entityId: editingNote.localId, content });
        } else {
          await enqueueNoteUpdate(account, {
            entityId: targetEntityId,
            noteId: editingNote.id,
            content,
            baseVersion: editingNote.version ?? 0,
          });
        }
        enqueued = true;

        const syncInfo = await performNotesSync(account);
        mergeConflicts(syncInfo);
        const remaining = (await loadNoteOps(account)).filter(
          op => op.entityId === targetEntityId
        );
        const hasConflict =
          remaining.some(op => op.status === 'conflict') ||
          syncInfo.conflicts.some(item => item.entityId === targetEntityId);

        if (!hasConflict) {
          if (editingNote.localId) {
            if (syncInfo.syncedAdd.includes(editingNote.localId) || remaining.length === 0) {
              showToast('已保存');
            } else {
              showToast('修改失败，已留在本地，稍后自动同步');
            }
          } else if (
            syncInfo.syncedUpdate.includes(editingNote.id) ||
            remaining.length === 0
          ) {
            showToast('已保存');
          } else {
            showToast('修改失败，已留在本地，稍后自动同步');
          }
        }
      } else {
        const addOp = await enqueueNoteAdd(account, content);
        enqueued = true;
        const syncInfo: NoteSyncResult = await performNotesSync(account);
        mergeConflicts(syncInfo);
        const remaining = await loadNoteOps(account);
        const stillQueued = remaining.some(op => op.clientOpId === addOp.clientOpId);
        if (syncInfo.syncedAdd.includes(addOp.entityId) || !stillQueued) {
          showToast('已添加');
        } else {
          showToast('已保存到本地，稍后自动同步');
        }
      }

      closeEditor();
      await applySnapshot();
    } catch (err) {
      showToast(
        getNoteErrorMessage(err, editingNote ? '保存失败，请重试' : '添加失败，请重试')
      );
      if (enqueued) {
        closeEditor();
      }
    } finally {
      setBusy(false);
    }
  };

  const performDelete = async (note: NoteDisplayItem) => {
    if (busy) return;
    const account = accountRef.current;
    if (!account) {
      showToast('未登录，请先登录');
      return;
    }

    setBusy(true);
    try {
      const localOnly = !!note.localId;
      const targetEntityId = note.localId ?? String(note.id);
      if (localOnly) {
        await enqueueNoteDelete(account, { entityId: note.localId! });
      } else {
        await enqueueNoteDelete(account, {
          entityId: targetEntityId,
          noteId: note.id,
          baseVersion: note.version ?? 0,
        });
      }

      if (editingNote?.id === note.id && editingNote?.localId === note.localId) {
        closeEditor();
      }
      await applySnapshot();

      const syncInfo = await performNotesSync(account);
      mergeConflicts(syncInfo);
      const hasConflict =
        syncInfo.conflicts.some(item => item.entityId === targetEntityId);

      if (localOnly || syncInfo.syncedDelete.includes(note.id)) {
        showToast('已删除');
      } else if (!hasConflict) {
        showToast('已删除，稍后自动同步');
      }
      await applySnapshot();
    } catch (err) {
      showToast(getNoteErrorMessage(err, '删除失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePress = (note: NoteDisplayItem) => {
    setConfirmConfig({
      title: '删除笔记',
      message: '确定删除这条笔记吗？删除后无法恢复。',
      cancelText: '取消',
      confirmText: '删除',
      onCancel: () => setConfirmConfig(null),
      onConfirm: () => {
        setConfirmConfig(null);
        performDelete(note);
      },
    });
  };

  const handleConflictUseServer = async () => {
    const target = conflictQueue[0];
    const account = accountRef.current;
    if (!target || !account) return;

    await resolveNoteConflict(account, target.clientOpId, 'server');
    notifiedConflictRef.current.delete(target.clientOpId);
    setConflictQueue(prev => prev.filter(item => item.clientOpId !== target.clientOpId));
    showToast('已使用服务端版本');
    await applySnapshot();
    try {
      const list = await fetchNotes();
      await saveNotesCache(account, list);
    } catch {
      // 网络失败时保留本地已恢复的服务端冲突快照
    }
    await applySnapshot();
  };

  const handleConflictOverride = async () => {
    const target = conflictQueue[0];
    const account = accountRef.current;
    if (!target || !account) return;

    notifiedConflictRef.current.delete(target.clientOpId);
    setConflictQueue(prev => prev.filter(item => item.clientOpId !== target.clientOpId));
    await resolveNoteConflict(account, target.clientOpId, 'override');
    const syncInfo = await performNotesSync(account);
    mergeConflicts(syncInfo);
    await applySnapshot();
  };

  const currentConflict = conflictQueue[0];
  const canSubmit = normalizeNoteContent(input).length > 0;

  const getSyncStatusLabel = (status: NonNullable<NoteDisplayItem['syncStatus']>) => {
    if (status === 'pending') return '待同步';
    if (status === 'failed') return '同步失败';
    return '冲突待处理';
  };

  const renderNoteCard = (note: NoteDisplayItem) => (
    <View key={note.localId ?? String(note.id)} style={styles.noteCard}>
      <TouchableOpacity
        onPress={() => openEditEditor(note)}
        disabled={busy}
        activeOpacity={0.7}
      >
        <Text style={styles.noteContent} numberOfLines={5}>
          {note.content}
        </Text>
        <Text style={styles.noteTime}>{`创建时间：${formatNoteTime(note.create_time)}`}</Text>
        <Text style={styles.noteTime}>{`更新时间：${formatNoteTime(note.update_time)}`}</Text>
        {note.syncStatus ? (
          <Text style={styles.noteTime}>{getSyncStatusLabel(note.syncStatus)}</Text>
        ) : null}
      </TouchableOpacity>
      <View style={styles.cardFooter}>
        <Text style={styles.editHint}>点击笔记可编辑</Text>
        <TouchableOpacity
          style={[styles.deleteButton, busy && styles.disabled]}
          onPress={() => handleDeletePress(note)}
          disabled={busy}
          accessibilityLabel={`删除笔记-${note.localId ?? note.id}`}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Icon name="delete-outline" size={20} color={theme.colors.status.error} />
        </TouchableOpacity>
      </View>
    </View>
  );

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
        <Text style={styles.headerTitle}>我的笔记</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.contentContainer}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
          />
        }
      >
        {offline && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineBannerText}>当前离线，展示缓存笔记</Text>
          </View>
        )}

        <TouchableOpacity
          style={[styles.addButton, busy && styles.disabled]}
          onPress={openAddEditor}
          disabled={busy}
        >
          <Icon name="add" size={20} color={theme.colors.text.inverse} />
          <Text style={styles.addButtonText}>写笔记</Text>
        </TouchableOpacity>

        {editorVisible && (
          <View style={styles.editorCard}>
            <Text style={styles.editorTitle}>{editingNote ? '编辑笔记' : '新增笔记'}</Text>
            <TextInput
              style={styles.textInput}
              value={input}
              onChangeText={setInput}
              placeholder="请输入笔记内容"
              placeholderTextColor={theme.colors.text.placeholder}
              multiline
              textAlignVertical="top"
            />
            <View style={styles.editorActions}>
              <TouchableOpacity
                style={[styles.editorButton, styles.cancelButton]}
                onPress={closeEditor}
                disabled={busy}
              >
                <Text style={styles.cancelButtonText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[
                  styles.editorButton,
                  styles.submitButton,
                  (!canSubmit || busy) && styles.disabled,
                ]}
                onPress={handleSave}
                disabled={!canSubmit || busy}
              >
                <Text style={styles.submitButtonText}>
                  {busy ? '提交中...' : editingNote ? '保存' : '提交'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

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
        ) : items.length === 0 ? (
          <View style={styles.centerBox}>
            <Text style={styles.emptyText}>还没有笔记</Text>
          </View>
        ) : (
          items.map(renderNoteCard)
        )}
      </ScrollView>

      {confirmConfig && (
        <ConfirmDialog
          visible
          {...confirmConfig}
          onRequestClose={() => setConfirmConfig(null)}
        />
      )}

      {currentConflict && (
        <NoteConflictDialog
          visible
          actionLabel={currentConflict.op === 'delete' ? '删除笔记' : '修改笔记'}
          localContent={currentConflict.localContent}
          current={currentConflict.current}
          onUseServer={handleConflictUseServer}
          onOverride={handleConflictOverride}
        />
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
  offlineBanner: {
    backgroundColor: '#FFF4E5',
    alignItems: 'center',
    paddingVertical: 8,
    borderRadius: 8,
    marginBottom: 12,
  },
  offlineBannerText: {
    color: '#8A4B00',
    fontSize: 12,
    fontWeight: '600',
  },
  addButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.primary,
    marginBottom: 16,
  },
  addButtonText: {
    fontSize: 15,
    fontWeight: '600',
    color: theme.colors.text.inverse,
    marginLeft: 6,
  },
  editorCard: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 16,
    marginBottom: 16,
  },
  editorTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginBottom: 12,
  },
  textInput: {
    minHeight: 120,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 8,
    backgroundColor: theme.colors.background.neutral,
    padding: 12,
    fontSize: 15,
    color: theme.colors.text.primary,
  },
  editorActions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 12,
    marginTop: 12,
  },
  editorButton: {
    paddingHorizontal: 24,
    paddingVertical: 10,
    borderRadius: 20,
  },
  cancelButton: {
    backgroundColor: theme.colors.background.neutral,
  },
  cancelButtonText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
  },
  submitButton: {
    backgroundColor: theme.colors.primary,
  },
  submitButtonText: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.colors.text.inverse,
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
  noteCard: {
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
  noteContent: {
    fontSize: 15,
    color: theme.colors.text.primary,
    lineHeight: 22,
    marginBottom: 8,
  },
  noteTime: {
    fontSize: 12,
    color: theme.colors.text.placeholder,
    lineHeight: 18,
  },
  cardFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  editHint: {
    fontSize: 12,
    color: theme.colors.text.placeholder,
  },
  deleteButton: {
    padding: 4,
  },
  disabled: {
    opacity: 0.5,
  },
});

export default Notes;
