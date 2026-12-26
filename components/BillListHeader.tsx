import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import Icon from 'react-native-vector-icons/MaterialIcons';
import AnimatedNumber from './AnimatedNumber';
import { theme } from '../theme';

type BillListHeaderProps = {
  summary: { totalExpense: number; totalIncome: number };
  orderBy: 'ASC' | 'DESC';
  onToggleOrder: () => void;
  selectedTypeIdName: string;
  currentDate: string;
  onOpenTypePicker: () => void;
  onOpenDatePicker: () => void;
  insetsTop: number;
  bookName: string;
  onOpenBooks: () => void;
};

const BillListHeader: React.FC<BillListHeaderProps> = ({
  summary,
  orderBy,
  onToggleOrder,
  selectedTypeIdName,
  currentDate,
  onOpenTypePicker,
  onOpenDatePicker,
  insetsTop,
  bookName,
  onOpenBooks,
}) => {
  return (
    <Animated.View style={[styles.header, { paddingTop: insetsTop + 12 }]} layout={LinearTransition.springify().damping(26).stiffness(260)}>
      <View style={styles.headerRow}>
        <Text style={styles.headerLabel}>总支出：</Text>
        <AnimatedNumber style={styles.headerValue} value={summary.totalExpense} />
        <Text style={styles.headerLabel}>总收入：</Text>
        <AnimatedNumber style={styles.headerValue} value={summary.totalIncome} />
      </View>
      <View style={styles.headerBookRow}>
        <TouchableOpacity style={styles.bookBtn} onPress={onOpenBooks}>
          <Icon name="menu-book" size={16} color={theme.colors.text.inverse} />
          <Text style={[styles.headerBtnText, styles.bookBtnText]} numberOfLines={1}>
            {bookName}
          </Text>
          <Icon name="expand-more" size={16} color={theme.colors.text.inverse} />
        </TouchableOpacity>
      </View>
      <View style={styles.headerActions}>
        <TouchableOpacity
          style={styles.headerBtn}
          onPress={onToggleOrder}
        >
          <Text style={styles.headerBtnText}>{orderBy === 'ASC' ? '正序' : '倒序'}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerBtn} onPress={onOpenTypePicker}>
          <Text style={styles.headerBtnText}>
            {selectedTypeIdName}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity style={styles.headerBtn} onPress={onOpenDatePicker}>
          <Text style={styles.headerBtnText}>{currentDate}</Text>
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  header: {
    backgroundColor: theme.colors.primary,
    paddingBottom: 14,
    paddingHorizontal: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-start',
    marginBottom: 8
  },
  headerLabel: { color: theme.colors.text.inverse, fontSize: theme.typography.size.md },
  headerValue: { color: theme.colors.text.inverse, fontSize: theme.typography.size.xl, fontWeight: 'bold', marginRight: 24 },

  headerBookRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
  },
  bookBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255, 255, 255, 0.2)',
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 4,
    maxWidth: '70%',
  },
  bookBtnText: { marginHorizontal: 4 },
  headerActions: { flexDirection: 'row', justifyContent: 'flex-end' },
  headerBtn: {
    backgroundColor: theme.colors.btn,
    borderRadius: 8,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs,
    marginLeft: 8
  },
  headerBtnText: { color: theme.colors.text.inverse, fontSize: theme.typography.size.md },
});

export default BillListHeader;
