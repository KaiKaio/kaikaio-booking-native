import React, { useState, useEffect, useCallback, forwardRef, useImperativeHandle, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Modal,
  TextInput,
  Keyboard,
  Platform,
  Alert,
  Animated,
  Dimensions
} from 'react-native';
import type { KeyboardEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Carousel from 'react-native-reanimated-carousel';
import { useCategory } from '../context/CategoryContext';
import type { Category } from '@/types/category';
import CategoryIcon from './CategoryIcon';
import DatePicker from './DatePicker';
import Keypad from './Keypad';
import { theme } from '@/theme';
import { navigate } from '../utils/navigationRef';
import { getKeepLastDate } from '@/utils/storage';
import {
  getCategoryUsageMap,
  recordCategoryUsage,
  sortCategoriesByUsage,
} from '@/utils/categoryUsage';

export interface BillFormRef {
  open: (data?: BillData, options?: { prefill?: boolean }) => void;
}

interface BillFormProps {
  onSubmit?: (data: BillData) => void;
  // 连记模式：一次连续录多笔，最后统一提交后回调
  onBatchSubmitted?: (count: number) => void;
}

export interface BillData {
  amount: number;
  category: number; // id
  categoryName: string;
  date: string; // YYYY-MM-DD
  remark: string;
  type: '1' | '2'; // '1': expense, '2': income
}

// 取某类型下按 LRU 的默认分类：类型内最近使用的排前；
// 该类型无分类时回退到 categories[0]（可能是另一类型，宁缺毋错）
export function defaultCategoryFor(
  type: '1' | '2',
  categories: { id: number; type: '1' | '2' }[],
  usageMap: Record<number, number>
): { id: number; type: '1' | '2' } | undefined {
  const list = categories.filter(c => c.type === type);
  return sortCategoriesByUsage(list, usageMap)[0] ?? (categories[0] as any);
}

const BillForm = forwardRef<BillFormRef, BillFormProps>(({ onSubmit, onBatchSubmitted }, ref) => {
  const insets = useSafeAreaInsets();
  const { categories, refreshCategories } = useCategory();
  const [visible, setVisible] = useState(false);
  const [editData, setEditData] = useState<BillData | undefined>(undefined);
  // 预填模式：只填充表单初始值，不作为编辑（如剪贴板自动识别导入）
  const [prefillData, setPrefillData] = useState<BillData | undefined>(undefined);
  // 分类最近使用记录（LRU）：{ categoryId: timestamp }
  const [usageMap, setUsageMap] = useState<Record<number, number>>({});
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // ===== 连记模式：一次连续录多笔，最后统一提交 =====
  const [continuousMode, setContinuousMode] = useState(false);
  const [batchBills, setBatchBills] = useState<BillData[]>([]);
  
  // Form State
  const [amountStr, setAmountStr] = useState('0');
  const [category, setCategory] = useState<Category | undefined>(categories[0]);
  // 跟踪当前选中分类的 ref，供事件回调用最新值
  const categoryRef = useRef<Category | undefined>(category);
  // 同时更新 state 与 ref
  const setCategoryBoth = useCallback((c: any) => {
    categoryRef.current = c;
    setCategory(c);
  }, []);
  const [date, setDate] = useState(new Date());
  const [remark, setRemark] = useState('');
  const [showDatePicker, setShowDatePicker] = useState(false);
  const [activeType, setActiveType] = useState<'1' | '2'>('1'); // '1': expense, '2': income
  const [initialized, setInitialized] = useState(false);   // 当前打开周期内表单是否已初始化
  const activeTypeRef = useRef(activeType);               // 打开 effect 读取当前类型，避免把 activeType 放进依赖
  const formDirtyRef = useRef(false);                     // 打开后用户是否改过金额/备注
  const categoryTouchedRef = useRef(false);               // 用户手动点过分类（或编辑模式带分类进来）

  const [isRemarkInputFocused, setIsRemarkInputFocused] = useState(false);
  
  // 防抖：防止重复提交
  const isSubmittingRef = React.useRef(false);
  
  // 标记是否是首次打开 App
  const isFirstOpenRef = useRef(true);

  useImperativeHandle(ref, () => ({
    open: (data?: BillData, options?: { prefill?: boolean }) => {
      setEditData(options?.prefill ? undefined : data);
      setPrefillData(options?.prefill ? data : undefined);
      setVisible(true);
    }
  }));

  // Animation Logic
  const [modalVisible, setModalVisible] = useState(visible);
  const fadeAnim = React.useRef(new Animated.Value(0)).current;
  const slideAnim = React.useRef(new Animated.Value(Dimensions.get('window').height)).current;
  const remarkInputRef = React.useRef<TextInput | null>(null);

  useEffect(() => {
    if (visible) {
      setModalVisible(true);
      Animated.parallel([
        Animated.timing(fadeAnim, {
          toValue: 1,
          duration: 300,
          useNativeDriver: true,
        }),
        Animated.timing(slideAnim, {
          toValue: 0,
          duration: 300,
          useNativeDriver: true,
        }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(fadeAnim, {
          toValue: 0,
          duration: 250,
          useNativeDriver: true,
        }),
        Animated.timing(slideAnim, {
          toValue: Dimensions.get('window').height,
          duration: 250,
          useNativeDriver: true,
        }),
      ]).start(() => setModalVisible(false));
    }
  }, [visible, fadeAnim, slideAnim]);

  useEffect(() => {
    const showSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      (e: KeyboardEvent) => {
        setKeyboardVisible(true);
        // On Android, determine whether the app is running in full-screen (immersive)
        // mode by comparing screen and window heights. If full-screen, use the
        // original keyboard height; otherwise treat as no keyboard space adjustment.
        if (Platform.OS === 'android') {
          try {
            const screenH = Dimensions.get('screen').height;
            const windowH = Dimensions.get('window').height;
            const isFullScreen = Math.abs(screenH - windowH) < 1;
            setKeyboardHeight(isFullScreen ? (e.endCoordinates?.height ?? 0) : 0);
            return;
          } catch (err) {
            // Fallback to original behavior on any unexpected error
            setKeyboardHeight(e.endCoordinates?.height ?? 0);
            return;
          }
        }

        setKeyboardHeight(e.endCoordinates?.height ?? 0);
      }
    );
    const hideSub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide',
      () => {
        // 键盘隐藏时，手动让输入框失去焦点
        remarkInputRef.current?.blur();
        setKeyboardVisible(false);
        setKeyboardHeight(0);
      }
    );

    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  // Filter categories by active type, sorted by LRU (most recently used first)
  const categoryPages = useMemo(() => {
    const filteredCategories = categories.filter(cat => cat.type === activeType);
    const sortedCategories = sortCategoriesByUsage(filteredCategories, usageMap);

    const pages = [];
    const itemsWithManage = [...sortedCategories, { id: 'manage', isManageButton: true }];

    // Paginate categories for carousel (18 items per page)
    const ITEMS_PER_PAGE = 18;
    for (let i = 0; i < itemsWithManage.length; i += ITEMS_PER_PAGE) {
      pages.push(itemsWithManage.slice(i, i + ITEMS_PER_PAGE));
    }

    return pages;
  }, [categories, activeType, usageMap]);

  // 切换收支类型：只更新当前分类，金额/备注/日期一律不动
  const switchType = useCallback((nextType: '1' | '2') => {
    Keyboard.dismiss();
    activeTypeRef.current = nextType;
    setActiveType(nextType);
    // 只在新类型下更新分类：金额/备注/日期一律不动
    const cur = categoryRef.current;
    if (!cur || cur.type !== nextType) {
      const def = defaultCategoryFor(nextType, categories, usageMap);
      if (def) setCategoryBoth(def);
    }
    formDirtyRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [categories, usageMap]);
  
  const windowWidth = Dimensions.get('window').width;

  // Reset form when opening
  useEffect(() => {
    if (!visible) {
      setInitialized(false);
      formDirtyRef.current = false;
      return;
    }

    // 每次打开重置连记批次；编辑账单时不进入连记模式
    setBatchBills([]);
    categoryTouchedRef.current = false;
    if (editData) setContinuousMode(false);

    const currentType = activeTypeRef.current;

    const initData = editData || prefillData;
    if (initData) {
      setAmountStr(initData.amount.toString());
      // Find category by ID if possible, otherwise name
      const cat = categories.find(c => c.id === initData.category || c.name === initData.categoryName) || categories[0];
      setCategoryBoth(cat);
      categoryTouchedRef.current = true;
      setActiveType(cat?.type || initData.type);
      activeTypeRef.current = cat?.type || initData.type;
      setDate(new Date(initData.date));
      setRemark(initData.remark);
      formDirtyRef.current = true;
      setInitialized(true);
    } else {
      setAmountStr('0');
      setRemark('');
      setInitialized(true);

      // 加载分类使用记录（LRU），默认选中最近使用的分类
      getCategoryUsageMap()
        .then(map => {
          setUsageMap(map);
          const def = defaultCategoryFor(currentType, categories, map);
          if (def) setCategoryBoth(def);
        })
        .catch(() => {
          const def = defaultCategoryFor(currentType, categories, {});
          if (def) setCategoryBoth(def);
        });

        // Try to load last used date
        const loadDate = async () => {
          try {
            // 首次打开 App 时，根据设置决定是否使用上次日期
            if (isFirstOpenRef.current) {
              isFirstOpenRef.current = false;
              const keepLastDate = await getKeepLastDate();
              
              if (keepLastDate) {
                const lastDate = await AsyncStorage.getItem('LAST_BILL_DATE');
                if (lastDate) {
                  const parts = lastDate.split('-');
                  if (parts.length === 3) {
                    const year = parseInt(parts[0], 10);
                    const month = parseInt(parts[1], 10);
                    const day = parseInt(parts[2], 10);
                    setDate(new Date(year, month - 1, day));
                    return;
                  }
                  const d = new Date(lastDate);
                  if (!isNaN(d.getTime())) {
                    setDate(d);
                    return;
                  }
                }
              }
              // 如果不保留或没有上次日期，使用今天
              setDate(new Date());
              return;
            }
            
            // 非首次打开，按原逻辑使用上次日期
            const lastDate = await AsyncStorage.getItem('LAST_BILL_DATE');
            if (lastDate) {
              const parts = lastDate.split('-');
              if (parts.length === 3) {
                const year = parseInt(parts[0], 10);
                const month = parseInt(parts[1], 10);
                const day = parseInt(parts[2], 10);
                setDate(new Date(year, month - 1, day));
                return;
              }
              const d = new Date(lastDate);
              if (!isNaN(d.getTime())) {
                setDate(d);
                return;
              }
            }
            setDate(new Date());
          } catch (error) {
            console.error('Failed to load date', error);
            setDate(new Date());
          }
        };
        loadDate();
    }
    setShowDatePicker(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, editData, prefillData]);

  // 分类晚到 / 刷新时的安全补位（只补位、不重置）
  useEffect(() => {
    if (!visible || !initialized) return;
    if (categoryTouchedRef.current) return; // 用户已手动选过分类，绝不覆盖
    if (!categories.length) return;
    // 仅当当前选中分类与 activeType 不一致时才补位（含未选中任何分类的情况）
    if (category?.type !== activeTypeRef.current) {
      const def = defaultCategoryFor(activeTypeRef.current, categories, usageMap);
      if (def) setCategoryBoth(def);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, initialized, categories]);

  const handleSubmit = () => {
    // 防抖检查：如果正在提交，直接返回（连记模式不受限，支持快速连续录入）
    if (isSubmittingRef.current && !continuousMode) {
      return;
    }

    // 分类未就绪（列表为空且未选中分类）：提示并拦截，避免访问 undefined 崩溃
    if (!category || typeof category.id !== 'number') {
      Alert.alert('提示', '暂无可用分类，请先新建分类');
      return;
    }

    const amount = parseFloat(amountStr);
    if (amount <= 0) {
      Alert.alert('提示', '是不是忘了输入金额？');
      return;
    }

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const dateStr = `${year}-${month}-${day}`;

    // Save last used date（保存本次使用日期，便于下次再次打开Form时快速填写）
    AsyncStorage.setItem('LAST_BILL_DATE', dateStr).catch(err => console.warn('Failed to save date', err));

    // 记录分类使用（LRU），下次打开时高频分类置顶
    recordCategoryUsage(category.id).catch(err => console.warn('Failed to record category usage', err));

    const data: BillData = {
      amount,
      category: category.id,
      categoryName: category.name,
      date: dateStr,
      remark,
      type: category.type
    };

    // 连记模式：先收入批次，重置金额/备注，保留分类与日期继续录入
    if (continuousMode) {
      setBatchBills(prev => [...prev, data]);
      setAmountStr('0');
      setRemark('');
      return;
    }

    // 标记为正在提交
    isSubmittingRef.current = true;
    onSubmit?.(data);
    setVisible(false);
    
    // 延迟重置提交状态，防止快速重复点击
    setTimeout(() => {
      isSubmittingRef.current = false;
    }, 1000);
  };

  // 连记模式：统一提交批次内全部账单
  const handleBatchSubmit = () => {
    if (batchBills.length === 0) return;
    batchBills.forEach(item => onSubmit?.(item));
    onBatchSubmitted?.(batchBills.length);
    setBatchBills([]);
    setContinuousMode(false);
    setVisible(false);
  };

  // 关闭表单：连记批次未提交时先确认，避免误丢
  const requestClose = () => {
    Keyboard.dismiss();
    if (batchBills.length > 0) {
      Alert.alert(
        '连记未提交',
        `已连记 ${batchBills.length} 笔还未提交，如何处理？`,
        [
          { text: '放弃', style: 'destructive', onPress: () => { setBatchBills([]); setContinuousMode(false); setVisible(false); } },
          { text: '统一提交', onPress: handleBatchSubmit },
        ]
      );
      return;
    }
    setVisible(false);
  };

  // Date picker was extracted to components/DatePicker.tsx

  const keyboardOffset = Platform.OS === 'ios'
    ? Math.max(0, keyboardHeight - insets.bottom)
    : Math.max(0, keyboardHeight + 8);

  const overlayAnimatedStyle = useMemo(() => ({
    opacity: fadeAnim
  }), [fadeAnim]);

  const panelDynamicStyle = useMemo(() => ({
    paddingBottom: Math.max(20, insets.bottom),
    bottom: isRemarkInputFocused && keyboardVisible
      ? keyboardOffset
      : 0,
    transform: [{ translateY: slideAnim }]
  }), [insets.bottom, isRemarkInputFocused, keyboardVisible, keyboardOffset, slideAnim]);

  return (
    <Modal
      transparent
      visible={modalVisible}
      animationType="none"
      statusBarTranslucent
      onRequestClose={requestClose}
    >
      <View style={styles.avoidView}>
        <Animated.View 
          style={[styles.overlay, overlayAnimatedStyle]}
        >
          <TouchableOpacity
            style={styles.avoidView}
            activeOpacity={1} 
            onPress={requestClose}
          />
        </Animated.View>


        <Animated.View style={[
          styles.panel,
          panelDynamicStyle
        ]}>
          {/* Header */}
          <View style={styles.header}>
            <TouchableOpacity onPress={requestClose}>
              <Text style={styles.cancelBtn}>取消</Text>
            </TouchableOpacity>
            <Text style={styles.title}>{editData ? '编辑账单' : '记一笔'}</Text>
            <View style={styles.headerRight}>
              {!editData && (
                <TouchableOpacity
                  style={[styles.continuousChip, continuousMode && styles.continuousChipActive]}
                  onPress={() => setContinuousMode(prev => !prev)}
                >
                  <Text
                    style={[
                      styles.continuousChipText,
                      continuousMode && styles.continuousChipTextActive,
                    ]}
                  >
                    连记{batchBills.length > 0 ? ` ${batchBills.length}` : ''}
                  </Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity
                onPress={handleSubmit}
                disabled={!category}
                style={!category && { opacity: 0.4 }}
              >
                <Text style={styles.submitBtn}>
                  {continuousMode && !editData ? '记入' : '完成'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>

          <View style={styles.mainHeader}>
            {/* Amount Display */}
            <View style={styles.amountContainer}>
              <Text style={styles.currency}>￥</Text>
              <Text style={styles.amount}>{amountStr}</Text>
            </View>

            {/* Type Tab */}
            <View style={styles.typeTabContainer}>
              <TouchableOpacity 
                style={[styles.typeTab, activeType === '1' && styles.typeTabActive]}
                onPress={() => switchType('1')}
              >
                <Text style={[styles.typeTabText, activeType === '1' && styles.typeTabTextActive]}>支出</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.typeTab, activeType === '2' && styles.typeTabActive]}
                onPress={() => switchType('2')}
              >
                <Text style={[styles.typeTabText, activeType === '2' && styles.typeTabTextActive]}>收入</Text>
              </TouchableOpacity>
            </View>
          </View>

          {/* Category Selection */}
          <View style={styles.categoryContainer}>
            {/* categoryPages 始终包含「管理」占位项，空分类时以 categories.length 判定空态 */}
            {categories.length > 0 ? (
              <Carousel
                width={windowWidth}
                height={240}
                data={categoryPages}
                renderItem={({ item: pageItems }) => (
                  <View style={styles.categoryPage}>
                    {pageItems.map((cat: any) => (
                      <TouchableOpacity 
                        key={cat.id} 
                        style={[styles.catItem, category?.id === cat.id && styles.selectedCat]}
                        onPress={() => {
                          Keyboard.dismiss();
                          if (cat.isManageButton) {
                            setVisible(false);
                            setTimeout(() => {
                              navigate('CategoryEdit', { type: activeType });
                            }, 300);
                          } else {
                            categoryTouchedRef.current = true;
                            setCategoryBoth(cat);
                          }
                        }}
                      >
                        {cat.isManageButton ? (
                          <>
                            <View style={styles.addCatIconWrap}>
                              <Text style={styles.addCatIcon}>+</Text>
                            </View>
                            <Text style={styles.catName}>管理</Text>
                          </>
                        ) : (
                          <>
                            <View style={[
                              styles.catIconWrap,
                              cat?.background_color && { backgroundColor: cat.background_color },
                              category?.id === cat.id && styles.selectedCatIconWrap
                            ]}>
                              <CategoryIcon icon={cat.icon} size={22} color={theme.colors.text.inverse} />
                            </View>
                            <Text style={[styles.catName, category?.id === cat.id && styles.selectedCatName]}>{cat.name}</Text>
                          </>
                        )}
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
                loop={false}
                autoPlay={false}
                pagingEnabled
                snapEnabled
              />
            ) : (
              <View style={styles.categoryEmpty}>
                <Text style={styles.categoryEmptyText}>暂无分类</Text>
                <View style={styles.categoryEmptyActions}>
                  <TouchableOpacity style={styles.categoryEmptyBtn} onPress={() => refreshCategories()}>
                    <Text style={styles.categoryEmptyBtnText}>重试</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.categoryEmptyBtn}
                    onPress={() => {
                      Keyboard.dismiss();
                      navigate('CategoryEdit', { type: activeType });
                    }}
                  >
                    <Text style={styles.categoryEmptyBtnText}>新建分类</Text>
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </View>

          {/* Inputs Row */}
          <View style={styles.inputsRow}>
              <TouchableOpacity 
                style={styles.dateInput} 
                onPress={() => {
                  Keyboard.dismiss()
                  setShowDatePicker(!showDatePicker)
                }}
              >
                <Text style={styles.label}>日期</Text>
                <Text style={styles.value}>{date.getFullYear()}-{String(date.getMonth() + 1).padStart(2, '0')}-{String(date.getDate()).padStart(2, '0')}</Text>
              </TouchableOpacity>
              
              <View style={styles.remarkInputContainer}>
                <Text style={styles.label}>备注</Text>
                <TextInput
                  style={styles.remarkInput}
                  ref={remarkInputRef}
                  placeholder="写点什么..."
                  value={remark}
                  onChangeText={setRemark}
                  onFocus={() => {
                    formDirtyRef.current = true;
                    setIsRemarkInputFocused(true);
                  }}
                  onBlur={() => setIsRemarkInputFocused(false)}
                  maxLength={50}
                  returnKeyType="done"
                  onSubmitEditing={Keyboard.dismiss}
                />
              </View>
          </View>

          {/* 连记批次：统一提交入口 */}
          {continuousMode && batchBills.length > 0 && (
            <TouchableOpacity style={styles.batchBar} onPress={handleBatchSubmit}>
              <Text style={styles.batchBarText}>统一提交 {batchBills.length} 笔</Text>
            </TouchableOpacity>
          )}

          {/* Bottom Area: Keypad or DatePicker */}
          <View style={[styles.bottomArea, isRemarkInputFocused && styles.bottomAreaFocused]}>
            {showDatePicker ? (
              <DatePicker
                date={date}
                onChange={(d) => setDate(d)}
                onClose={() => setShowDatePicker(false)}
                onSwitchToKeypad={() => setShowDatePicker(false)}
              />
            ) : (
              <Keypad
                amountStr={amountStr}
                onChange={(s) => {
                  formDirtyRef.current = true;
                  setAmountStr(s);
                }}
              />
            )}
          </View>

        </Animated.View>
      </View>
    </Modal>
  );
});

const styles = StyleSheet.create({
  avoidView: {
    flex: 1,
  },
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  panel: {
    backgroundColor: theme.colors.background.paper,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 20, // safe area
    position: 'absolute',
    bottom: 0,
    width: '100%',
    elevation: 10,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  cancelBtn: { color: theme.colors.text.secondary, fontSize: 16 },
  submitBtn: { color: theme.colors.primary, fontSize: 16, fontWeight: 'bold' },
  title: { fontSize: 18, fontWeight: 'bold', color: theme.colors.text.primary },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  continuousChip: {
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 3,
    marginRight: 12,
  },
  continuousChipActive: {
    backgroundColor: theme.colors.primary,
    borderColor: theme.colors.primary,
  },
  continuousChipText: {
    fontSize: 13,
    color: theme.colors.text.secondary,
  },
  continuousChipTextActive: {
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  batchBar: {
    backgroundColor: theme.colors.primary,
    alignItems: 'center',
    paddingVertical: 10,
  },
  batchBarText: {
    color: theme.colors.text.inverse,
    fontSize: 14,
    fontWeight: '600',
  },

  mainHeader: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    marginHorizontal: 16,
    marginVertical: 18
  },
  
  amountContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  currency: { fontSize: 18, fontWeight: 'bold', color: theme.colors.text.primary, marginRight: 4 },
  amount: { fontSize: 24, fontWeight: 'bold', color: theme.colors.text.primary },

  categoryContainer: {
    height: 240,
    paddingVertical: 0,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  categoryPage: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  categoryEmpty: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 },
  categoryEmptyText: { fontSize: 14, color: theme.colors.text.placeholder, marginBottom: 12 },
  categoryEmptyActions: { flexDirection: 'row', gap: 12 },
  categoryEmptyBtn: { paddingHorizontal: 16, paddingVertical: 8, borderWidth: 1, borderColor: theme.colors.primary, borderRadius: 16 },
  categoryEmptyBtnText: { fontSize: 14, color: theme.colors.primary, fontWeight: '500' },
  typeTabContainer: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
  },
  typeTab: {
    paddingVertical: theme.spacing.xs,
    paddingHorizontal: theme.spacing.md,
    borderRadius: 4, // inner radius can be smaller
    backgroundColor: theme.colors.background.default
  },
  typeTabActive: {
    backgroundColor: theme.colors.primary,
    shadowColor: theme.colors.primary,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 2,
  },
  typeTabText: {
    fontSize: 14,
    color: theme.colors.text.secondary,
    fontWeight: '500',
  },
  typeTabTextActive: {
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
  catItem: {
    alignItems: 'center',
    width: '16.666666%',
    marginBottom: 16,
  },
  selectedCat: {
    // Highlight style
  },
  catIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: theme.colors.background.default,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 4,
  },
  selectedCatIconWrap: {
    backgroundColor: theme.colors.background.primaryLight,
    shadowColor: theme.colors.primary,
    shadowOffset: { width: 4, height: 4 },
    shadowOpacity: 1, 
    shadowRadius: 3,
  },
  catIcon: { fontSize: 24 },
  catName: { fontSize: 12, color: theme.colors.text.secondary },
  selectedCatName: { color: theme.colors.primary, fontWeight: 'bold' },
  addCatIconWrap: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderStyle: 'dashed',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 4,
  },
  addCatIcon: {
    fontSize: 24,
    lineHeight: 24,
    color: theme.colors.text.placeholder,
    fontWeight: '300',
  },

  inputsRow: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  dateInput: {
    marginRight: 16,
    justifyContent: 'center',
  },
  remarkInputContainer: {
    flex: 1,
    justifyContent: 'center',
  },
  label: { fontSize: 12, color: theme.colors.text.placeholder, marginBottom: 4 },
  value: { fontSize: 14, color: theme.colors.text.primary },
  remarkInput: {
    fontSize: 14,
    color: theme.colors.text.primary,
    padding: 0,
    height: 20, // Single line height visually, but logic handles text
  },

  bottomArea: {
    height: 210,
    backgroundColor: theme.colors.background.neutral,
  },
  bottomAreaFocused: {
    display: 'none',
  },

  // Date Picker Styles
  datePickerContainer: {
    flex: 1,
    backgroundColor: theme.colors.background.paper,
  },
  dateHeader: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 12,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
    position: 'relative',
  },
  numBtn: {
    position: 'absolute',
    left: 16,
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: theme.colors.background.neutral,
    borderRadius: 14,
  },
  todayBtn: {
    position: 'absolute',
    right: 16,
    paddingVertical: 6,
    paddingHorizontal: 12,
    backgroundColor: theme.colors.background.neutral,
    borderRadius: 14,
  },
  todayText: {
    fontSize: 12,
    color: theme.colors.text.primary,
  },
  arrow: { fontSize: 20, paddingHorizontal: 20 },
  numText: { fontSize: 12, color: theme.colors.text.primary },
  dateTitle: { fontSize: 16, fontWeight: 'bold' },
  daysGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    padding: 8,
  },
  dayItem: {
    width: '14.28%', // 7 days
    aspectRatio: 1,
    justifyContent: 'center',
    alignItems: 'center',
    marginVertical: 4,
  },
  selectedDay: {
    backgroundColor: theme.colors.primary,
    borderRadius: 20,
  },
  dayText: { fontSize: 14, color: theme.colors.text.primary },
  selectedDayText: { color: theme.colors.text.inverse },
});

export default BillForm;
