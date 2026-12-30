import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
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
import type { NoteItem } from '../types/note';
import ConfirmDialog, { ConfirmDialogConfig } from '../components/ConfirmDialog';
import { showToast } from '../utils/toast';
import { addNote, deleteNote, fetchNotes, updateNote } from '../services/note';
import { formatNoteTime, getNoteErrorMessage, normalizeNoteContent } from '../utils/note';

const Notes = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();

  const [items, setItems] = useState<NoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [editorVisible, setEditorVisible] = useState(false);
  const [editingNote, setEditingNote] = useState<NoteItem | null>(null);
  const [input, setInput] = useState('');
  const [confirmConfig, setConfirmConfig] = useState<ConfirmDialogConfig | null>(null);

  // 内部消化加载异常并写入 error 状态，避免写操作成功后因刷新异常误报失败
  const loadNotes = useCallback(async () => {
    try {
      const list = await fetchNotes();
      setItems(list);
      setError(null);
    } catch (err) {
      setError(getNoteErrorMessage(err, '获取笔记列表失败'));
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    (async () => {
      await loadNotes();
      if (mounted) setLoading(false);
    })();
    return () => {
      mounted = false;
    };
  }, [loadNotes]);

  const retryLoad = async () => {
    setLoading(true);
    await loadNotes();
    setLoading(false);
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await loadNotes();
    setRefreshing(false);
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

  const openEditEditor = (note: NoteItem) => {
    if (busy) return;
    setEditingNote(note);
    setInput(note.content);
    setEditorVisible(true);
  };

  const handleSave = async () => {
    const content = normalizeNoteContent(input);
    if (!content || busy) return;

    if (editingNote) {
      // 内容未变化时直接关闭编辑面板，不请求后端
      if (content === editingNote.content) {
        closeEditor();
        return;
      }
      setBusy(true);
      try {
        await updateNote(editingNote.id, content);
        closeEditor();
        await loadNotes();
        showToast('已保存');
      } catch (err) {
        // 失败不清空输入、不关闭编辑面板
        showToast(getNoteErrorMessage(err, '保存失败，请重试'));
      } finally {
        setBusy(false);
      }
      return;
    }

    setBusy(true);
    try {
      await addNote(content);
      closeEditor();
      await loadNotes();
      showToast('已添加');
    } catch (err) {
      showToast(getNoteErrorMessage(err, '添加失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const performDelete = async (note: NoteItem) => {
    if (busy) return;
    setBusy(true);
    try {
      await deleteNote(note.id);
      if (editingNote?.id === note.id) {
        closeEditor();
      }
      await loadNotes();
      showToast('已删除');
    } catch (err) {
      showToast(getNoteErrorMessage(err, '删除失败，请重试'));
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePress = (note: NoteItem) => {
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

  const canSubmit = normalizeNoteContent(input).length > 0;

  const renderNoteCard = (note: NoteItem) => (
    <View key={note.id} style={styles.noteCard}>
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
      </TouchableOpacity>
      <View style={styles.cardFooter}>
        <Text style={styles.editHint}>点击笔记可编辑</Text>
        <TouchableOpacity
          style={[styles.deleteButton, busy && styles.disabled]}
          onPress={() => handleDeletePress(note)}
          disabled={busy}
          accessibilityLabel={`删除笔记-${note.id}`}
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
