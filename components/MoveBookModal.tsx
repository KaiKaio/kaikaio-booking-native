import React from 'react';
import {
  ActivityIndicator,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { theme } from '@/theme';
import type { Book } from '../services/books';

interface MoveBookModalProps {
  visible: boolean;
  title: string;
  books: Book[];
  currentBookId: number;
  busy?: boolean;
  onSelect: (book: Book) => void;
  onClose: () => void;
}

/**
 * 账单「移动到指定账本」弹窗：列出除当前账本外的可选账本
 */
const MoveBookModal: React.FC<MoveBookModalProps> = ({
  visible,
  title,
  books,
  currentBookId,
  busy,
  onSelect,
  onClose,
}) => {
  const options = books.filter(book => book.id !== currentBookId);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <TouchableOpacity style={styles.overlay} activeOpacity={1} onPress={onClose}>
        <View style={styles.panel}>
          <Text style={styles.title}>{title}</Text>
          {options.length === 0 ? (
            <Text style={styles.emptyText}>暂无其他账本，请先在「账本管理」中新建账本</Text>
          ) : (
            <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
              {options.map(book => (
                <TouchableOpacity
                  key={book.id}
                  style={styles.option}
                  onPress={() => onSelect(book)}
                  disabled={busy}
                >
                  <Icon name="menu-book" size={20} color={theme.colors.primary} />
                  <Text style={styles.optionText} numberOfLines={1}>
                    {book.name}
                  </Text>
                  {busy ? <ActivityIndicator size="small" color={theme.colors.primary} /> : null}
                </TouchableOpacity>
              ))}
            </ScrollView>
          )}
          <TouchableOpacity style={styles.cancelBtn} onPress={onClose} disabled={busy}>
            <Text style={styles.cancelText}>取消</Text>
          </TouchableOpacity>
        </View>
      </TouchableOpacity>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.4)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 32,
  },
  panel: {
    width: '100%',
    maxHeight: '70%',
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 20,
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    color: theme.colors.text.primary,
    textAlign: 'center',
    marginBottom: 16,
  },
  emptyText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 16,
  },
  list: {
    maxHeight: 260,
  },
  option: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  optionText: {
    flex: 1,
    marginLeft: 10,
    fontSize: 15,
    color: theme.colors.text.primary,
  },
  cancelBtn: {
    marginTop: 16,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.neutral,
  },
  cancelText: {
    fontSize: 15,
    color: theme.colors.text.secondary,
    fontWeight: '500',
  },
});

export default MoveBookModal;
