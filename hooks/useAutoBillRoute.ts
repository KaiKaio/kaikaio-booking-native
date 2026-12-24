import { useEffect, useRef } from 'react';
import type { RouteProp } from '@react-navigation/native';
import type { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import type { BillFormRef } from '../components/BillForm';
import type { Category } from '../types/category';
import type { MainTabParamList } from '../types/navigation';

export const useAutoBillRoute = (
  route: RouteProp<MainTabParamList, 'List'>,
  navigation: BottomTabNavigationProp<MainTabParamList, 'List'>,
  categoriesRef: { current: Category[] },
  billFormRef: { current: BillFormRef | null }
) => {
  // 处理自动记账参数（剪贴板识别导入 / 支付通知一键记账）
  // 注意：不能在此 effect 里 return clearTimeout(timer)——setParams 会触发本 effect 立即重跑，
  // 重跑前执行的 cleanup 会取消下方要打开表单的定时器，导致表单永远弹不出来。
  // 因此改用 autoBillHandledRef 做幂等防重，且不清理定时器（组件卸载后 billFormRef 为 null，open 是安全空操作）。
  const autoBillHandledRef = useRef(false);
  // 当前自动记账表单对应的事件 id（提交保存成功后用于 ack 原生通知缓冲）
  const autoBillEventIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const autoBill = route.params?.autoBill;
    const autoBillEventId = route.params?.autoBillEventId;
    console.log('[List] autoBill effect triggered');
    if (!autoBill) {
      // 参数被清除，允许下一次自动记账
      autoBillHandledRef.current = false;
      return;
    }
    if (autoBillHandledRef.current) return;
    autoBillHandledRef.current = true;
    autoBillEventIdRef.current = autoBillEventId;

    // 立即清除参数，防止重复触发
    navigation.setParams({ autoBill: undefined, autoBillEventId: undefined });

    // 延迟一点以确保组件已渲染
    setTimeout(() => {
      const billType: '1' | '2' = autoBill.type === 'expense' ? '1' : '2';
      // 根据猜测分类名在用户分类库中按名称匹配，匹配不到则回退该类型首个分类
      const list = categoriesRef.current;
      const matched = autoBill.category
        ? list.find(c => c.name === autoBill.category && c.type === billType)
        : undefined;
      const fallback = list.find(c => c.type === billType);
      const cat = matched || fallback;

      // 账单日期优先取通知时间（autoBill.date 是 ISO 字符串，解析后取本地年月日），
      // 避免 App 被杀后延迟补记把日期记成当天；取不到或非法时回退今天
      const rawBillDate = autoBill.date;
      const parsedBillDate = rawBillDate
        ? new Date(rawBillDate instanceof Date ? rawBillDate.getTime() : String(rawBillDate))
        : null;
      const billDate =
        parsedBillDate && !Number.isNaN(parsedBillDate.getTime()) ? parsedBillDate : new Date();
      const dateStr = `${billDate.getFullYear()}-${String(billDate.getMonth() + 1).padStart(2, '0')}-${String(billDate.getDate()).padStart(2, '0')}`;

      billFormRef.current?.open({
        amount: autoBill.amount,
        category: cat?.id ?? 0,
        categoryName: cat?.name ?? '',
        date: dateStr,
        remark: `[自动识别]${autoBill.merchant ? ` ${autoBill.merchant}` : ''}`,
        type: billType
      }, { prefill: true });
    }, 500);
  }, [route.params, navigation, categoriesRef, billFormRef]);

  // 处理「漏记提示等场景」跳转过来直接打开记账表单
  useEffect(() => {
    if (!route.params?.openForm) return;
    navigation.setParams({ openForm: undefined });
    const timer = setTimeout(() => billFormRef.current?.open(), 300);
    return () => clearTimeout(timer);
  }, [route.params, navigation, billFormRef]);

  const clearAutoBillEventId = () => {
    autoBillEventIdRef.current = undefined;
  };

  return { autoBillEventIdRef, clearAutoBillEventId };
};
