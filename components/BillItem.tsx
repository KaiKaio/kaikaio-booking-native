import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Alert,
  ActivityIndicator
} from 'react-native';
import Animated, {
  FadeInDown,
  FadeOutDown,
  LinearTransition,
  interpolateColor,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming
} from 'react-native-reanimated';
import ReanimatedSwipeable, { SwipeableMethods } from 'react-native-gesture-handler/ReanimatedSwipeable';
import Icon from 'react-native-vector-icons/MaterialIcons';
import CategoryIcon from './CategoryIcon';
import { deleteBill } from '../services/bill';
import { getApiBusinessErrorCode } from '../request';
import { cleanRecurringRemark } from '../services/recurringBills';
import { theme } from '@/theme';
import { useCategory } from '../context/CategoryContext';
import { showToast } from '../utils/toast';

export interface BillItemProps {
  id: number;
  type: string;
  typeId: number;
  icon: string;
  remark: string;
  amount: number;
  payType?: '1' | '2';  // '1'=支出, '2'=收入
  version?: number;
  onDeleteSuccess?: () => void;
  // 删除回调：用于处理“本地乐观数据”删除（避免误调用真实删除接口）
  onDelete?: (payload: { id: number; localId?: string; syncStatus?: 'syncing' | 'synced' | 'failed' }) => Promise<void> | void;
  // 服务端已有账单删除回调：由父组件写入离线 delete op 并驱动列表更新
  onDeleteServer?: (serverId: number, version?: number) => Promise<void> | void;
  onEdit?: (id: number) => void;
  onMoveToBook?: (id: number) => void;
  isLast?: boolean;
  // 同步状态相关
  syncStatus?: 'syncing' | 'synced' | 'failed';
  localId?: string;
  onRetry?: (localId: string) => void;
  isHighlighted?: boolean;
}

const BillItem: React.FC<BillItemProps> = ({ id, type, typeId, icon, remark, amount, payType, version, onDeleteSuccess, onDelete, onDeleteServer, onEdit, onMoveToBook, isLast, syncStatus, localId, onRetry, isHighlighted }) => {
  const [deleting, setDeleting] = useState(false);
  const swipeableRef = useRef<SwipeableMethods>(null);
  // 高亮闪烁进度（0=正常背景，1=高亮背景），由 reanimated 在 UI 线程驱动
  const flash = useSharedValue(0);
  // 周期账单 remark 携带的防重结构化标记（cfg/due）不展示给用户
  const displayRemark = cleanRecurringRemark(remark || '');

  const { getCategoryItem } = useCategory();

  const categoryBgColor = useMemo(() => {
    return getCategoryItem(Number(typeId))?.background_color || theme.colors.background.primaryLight;
  }, [getCategoryItem, typeId]); // 依赖 getCategoryItem，确保更新时能获取最新分类数据

  useEffect(() => {
    if (isHighlighted) {
      // 每秒闪 1 次（500ms 亮，500ms 灭），持续 3 秒（共 3 次循环），结束后回到正常背景
      flash.value = 0;
      flash.value = withSequence(
        withTiming(1, { duration: 500 }),
        withTiming(0, { duration: 500 }),
        withTiming(1, { duration: 500 }),
        withTiming(0, { duration: 500 }),
        withTiming(1, { duration: 500 }),
        withTiming(0, { duration: 500 })
      );
    } else {
      flash.value = 0;
    }
  }, [isHighlighted, flash]);

  const animatedStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      flash.value,
      [0, 1],
      [theme.colors.background.paper, theme.colors.background.primaryLight]
    )
  }));

  // 根据 payType 判断颜色：1=支出（绿色），2=收入（红色）
  const amountColor = payType === '1' ? theme.colors.status.success : theme.colors.status.error;

  const handleDelete = async () => {
    setDeleting(true);
    try {
      // 乐观更新（本地数据）直接走本地删除逻辑，避免错误调用真实删除接口
      if (localId && id < 0) {
        if (!onDelete) {
          showToast('本地删除未配置，请重试');
          return;
        }
        await onDelete({ id, localId, syncStatus });
        // 仅关闭滑动组件：本地列表由父组件更新
        swipeableRef.current?.close();
        return;
      }

      // 服务端已有账单：优先走父组件统一离线删除管线
      if (onDeleteServer) {
        await onDeleteServer(id, version);
        swipeableRef.current?.close();
        return;
      }

      const res = await deleteBill(id, { baseVersion: version });
      if (res.code === 200) {
        // Close swipeable
        swipeableRef.current?.close();
        // Notify parent
        onDeleteSuccess?.();
      } else {
        showToast('删除失败，请重试');
      }
    } catch (error) {
      if (getApiBusinessErrorCode(error) === 409) {
        showToast('账单已被其他设备修改，请刷新后重试');
      } else {
        showToast('删除失败，请重试');
      }
      console.error(error);
    } finally {
      setDeleting(false);
    }
  };

  const confirmDelete = () => {
    Alert.alert(
      '提示',
      '确定要删除该账单吗？',
      [
        {
          text: '取消',
          style: 'cancel',
          onPress: () => {
            swipeableRef.current?.close();
          }
        },
        {
          text: '确认删除',
          style: 'destructive',
          onPress: handleDelete
        }
      ]
    );
  };

  const handleEdit = () => {
    swipeableRef.current?.close();
    onEdit?.(id);
  };

  // 处理同步状态点击
  const handleSyncStatusPress = () => {
    if (syncStatus === 'failed' && localId && onRetry) {
      onRetry(localId);
    }
  };

  // 渲染同步状态图标
  const renderSyncIndicator = () => {
    if (syncStatus === 'syncing') {
      return (
        <View style={styles.syncIndicator}>
          <ActivityIndicator size="small" color={theme.colors.status.info} />
        </View>
      );
    }
    if (syncStatus === 'failed') {
      return (
        <TouchableOpacity style={styles.syncIndicator} onPress={handleSyncStatusPress}>
          {/* <IconFont name="warning" size={18} color={theme.colors.status.warning} /> */}
          <Icon
            name={'warning'}
            size={18}
            color={theme.colors.status.warning}
          />
        </TouchableOpacity>
      );
    }
    return null;
  };

  const handleMoveToBook = () => {
    if (!onMoveToBook) return;
    swipeableRef.current?.close();
    onMoveToBook(id);
  };

  const renderRightActions = () => {
    return (
      <View style={styles.rightActions}>
        {onMoveToBook && id > 0 && (
          <TouchableOpacity
            style={styles.moveButton}
            onPress={handleMoveToBook}
          >
            <Text style={styles.moveText}>移账</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          style={styles.editButton}
          onPress={handleEdit}
        >
          <Text style={styles.editText}>编辑</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.deleteButton}
          onPress={confirmDelete}
          disabled={deleting}
        >
          {deleting ? (
            <ActivityIndicator color={theme.colors.text.inverse} />
          ) : (
            <Text style={styles.deleteText}>删除</Text>
          )}
        </TouchableOpacity>
      </View>
    );
  };

  return (
    <Animated.View
      layout={LinearTransition.springify().damping(26).stiffness(260)}
      entering={FadeInDown.duration(220)}
      exiting={FadeOutDown.duration(180)}
    >
      <ReanimatedSwipeable
        ref={swipeableRef}
        renderRightActions={renderRightActions}
        overshootRight={false}
      >
        <Animated.View style={[styles.item, isLast && styles.lastItem, animatedStyle]}>
        <View style={[
          styles.itemIconWrap,
          { backgroundColor: categoryBgColor }
        ]}>
          <CategoryIcon icon={icon} size={22} />
        </View>
        <View style={styles.itemInfo}>
          <Text style={styles.itemType}>{type}</Text>
          {displayRemark ? <Text style={styles.itemRemark}>{displayRemark}</Text> : null}
        </View>
        {renderSyncIndicator()}
        <Text style={[styles.itemAmount, { color: amountColor }]}>{ payType !== '1' && '+' }{amount.toFixed(2)}</Text>
        </Animated.View>
      </ReanimatedSwipeable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  item: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: theme.colors.background.paper,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.background.neutral
  },
  lastItem: {
    borderBottomWidth: 0,
    paddingBottom: 4,
  },
  itemIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.colors.background.primaryLight,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12
  },
  itemInfo: {
    flex: 1
  },
  itemType: {
    fontSize: theme.typography.size.md,
    fontWeight: theme.typography.weight.bold,
  },
  itemRemark: {
    fontSize: 12,
    color: theme.colors.text.secondary,
    marginTop: 2
  },
  itemAmount: {
    fontSize: 16,
    color: theme.colors.status.success,
    fontWeight: 500,
    minWidth: 60,
    textAlign: 'right'
  },
  rightActions: {
    flexDirection: 'row',
    height: '100%'
  },
  moveButton: {
    backgroundColor: theme.colors.status.warning,
    justifyContent: 'center',
    alignItems: 'center',
    width: 80,
    height: '100%'
  },
  moveText: {
    color: theme.colors.text.inverse,
    fontWeight: 'bold',
    fontSize: 14
  },
  editButton: {
    backgroundColor: theme.colors.status.info,
    justifyContent: 'center',
    alignItems: 'center',
    width: 80,
    height: '100%'
  },
  editText: {
    color: theme.colors.text.inverse,
    fontWeight: 'bold',
    fontSize: 14
  },
  deleteButton: {
    backgroundColor: theme.colors.status.error,
    justifyContent: 'center',
    alignItems: 'center',
    width: 80,
    height: '100%'
  },
  deleteText: {
    color: theme.colors.text.inverse,
    fontWeight: 'bold',
    fontSize: 14
  },
  syncIndicator: {
    marginRight: 8,
    justifyContent: 'center',
    alignItems: 'center',
  }
});

export default React.memo(BillItem);
