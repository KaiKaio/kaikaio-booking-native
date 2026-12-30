import React, { createContext, useContext } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import Animated, { FadeInDown, FadeOut, LinearTransition } from 'react-native-reanimated';
import BillItem from './BillItem';
import { theme } from '@/theme';
import type { AddBillParams } from '../types/bill';

// 同步状态类型
type SyncStatus = 'syncing' | 'synced' | 'failed';

// 定义 SubItem 类型
export type SubItem = {
  id: number;
  type: string;
  icon: string;
  remark: string;
  amount: number;
  typeId: number;
  date: string;
  payType: '1' | '2'; // '1'=支出，'2'=收入
  rawAmount: number;
  // 同步状态相关
  syncStatus?: SyncStatus; // 'syncing' | 'synced' | 'failed'
  localId?: string; // 本地唯一标识,用于乐观更新时定位
  retryParams?: AddBillParams; // 用于重试的参数
  opSyncStatus?: 'pending' | 'failed'; // 离线操作同步状态（预留）
  bookId?: number; // 账单所属账本（0 = 默认账本）
  version?: number; // 行版本号（乐观锁 base_version）
};

// 定义 DailyBillGroup 类型
export type DailyBillGroup = {
  date: string;
  total: number;
  income: number;
  items: SubItem[];
};

export type BillGroupItemProps = {
  item: DailyBillGroup;
  highlightedLocalId: string | null;
  onDeleteSuccess: () => void;
  onDelete: ({ id, localId }: { id: number; localId?: string }) => Promise<void>;
  onDeleteServer?: (serverId: number, version?: number) => Promise<void> | void;
  onEdit: (id: number) => void;
  onRetry: (localId: string) => Promise<void>;
};

const BillGroupItem: React.FC<BillGroupItemProps> = ({
  item,
  highlightedLocalId,
  onDeleteSuccess,
  onDelete,
  onDeleteServer,
  onEdit,
  onRetry,
}) => {
  return (
    <Animated.View
      style={styles.section}
      layout={LinearTransition.springify().damping(26).stiffness(260)}
      entering={FadeInDown.duration(250)}
      exiting={FadeOut.duration(200)}
    >
      <Animated.View style={styles.sectionHeader}>
        <Text style={styles.sectionDate}>{item.date}</Text>
        <Text style={styles.sectionStat}>
          支出: ￥{item.total.toFixed(2)} 收入: ￥{item.income.toFixed(2)}
        </Text>
      </Animated.View>
      {item.items.map((subItem: SubItem, index: number) => (
        <BillItem
          key={subItem.localId || subItem.id}
          isHighlighted={subItem.localId === highlightedLocalId}
          onDeleteSuccess={onDeleteSuccess}
          onDelete={onDelete}
          onDeleteServer={onDeleteServer}
          onEdit={onEdit}
          onRetry={onRetry}
          isLast={index === item.items.length - 1}
          {...subItem}
        />
      ))}
    </Animated.View>
  );
};

// ===== 扁平化列表行类型与行组件（供 List.tsx 使用） =====

export type BillRow =
  | { kind: 'header'; key: string; date: string; total: number; income: number }
  | {
      kind: 'item';
      key: string;
      item: SubItem;
      isFirstItem?: boolean;
      isLastItem?: boolean;
      isGroupLastRow?: boolean;
    };

export type BillRowProps = {
  row: BillRow;
  isHighlighted?: boolean;
};

export type BillRowActions = {
  onDeleteSuccess: () => void;
  onDelete: (payload: { id: number; localId?: string }) => Promise<void> | void;
  onDeleteServer?: (serverId: number, version?: number) => Promise<void> | void;
  onEdit: (id: number) => void;
  onRetry: (localId: string) => Promise<void>;
  onMoveToBook?: (id: number) => void;
};

const BillRowActionsContext = createContext<BillRowActions | null>(null);
export const BillRowActionsProvider = BillRowActionsContext.Provider;

const BillHeaderRow: React.FC<{ date: string; total: number; income: number }> = ({ date, total, income }) => (
  <Animated.View
    style={styles.rowHeader}
    entering={FadeInDown.duration(250)}
    layout={LinearTransition.springify().damping(26).stiffness(260)}
    exiting={FadeOut.duration(200)}
  >
    <Animated.View style={styles.sectionHeader}>
      <Text style={styles.sectionDate}>{date}</Text>
      <Text style={styles.sectionStat}>
        支出: ￥{total.toFixed(2)} 收入: ￥{income.toFixed(2)}
      </Text>
    </Animated.View>
  </Animated.View>
);

const BillRowItemComponent: React.FC<BillRowProps> = ({ row, isHighlighted }) => {
  const actions = useContext(BillRowActionsContext);

  if (row.kind === 'header') {
    return <BillHeaderRow date={row.date} total={row.total} income={row.income} />;
  }

  const subItem = row.item;
  return (
    <View
      style={[
        styles.rowCard,
        row.isFirstItem && styles.rowCardGap,
        row.isFirstItem && styles.rowCardFirst,
        row.isGroupLastRow && styles.rowCardLast,
        (row.isGroupLastRow || !row.isFirstItem) && styles.rowCardClip,
      ]}
    >
      <BillItem
        key={subItem.localId || subItem.id}
        isHighlighted={isHighlighted}
        isLast={row.isLastItem}
        onDeleteSuccess={actions?.onDeleteSuccess}
        onDelete={actions?.onDelete}
        onDeleteServer={actions?.onDeleteServer}
        onEdit={actions?.onEdit}
        onRetry={actions?.onRetry}
        onMoveToBook={actions?.onMoveToBook}
        {...subItem}
      />
    </View>
  );
};

export const BillRowItem = React.memo(BillRowItemComponent);

const styles = StyleSheet.create({
  section: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 12,
    marginHorizontal: theme.spacing.md,
    marginTop: 16,
    paddingBottom: 8,
    elevation: 2,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  sectionDate: {
    fontWeight: 'bold',
    fontSize: 16,
    color: theme.colors.text.primary,
  },
  sectionStat: {
    fontSize: 12,
    color: theme.colors.text.secondary,
  },
  rowHeader: {
    backgroundColor: theme.colors.background.paper,
    marginHorizontal: theme.spacing.md,
    marginTop: 16,
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
  },
  rowCard: {
    marginHorizontal: theme.spacing.md,
  },
  rowCardGap: {
    marginTop: -12,
  },
  rowCardClip: {
    overflow: 'hidden',
  },
  rowCardFirst: {
    borderTopLeftRadius: 12,
    borderTopRightRadius: 12,
  },
  rowCardLast: {
    borderBottomLeftRadius: 12,
    borderBottomRightRadius: 12,
  },
});

export default React.memo(BillGroupItem);
