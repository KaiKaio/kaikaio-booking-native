import { useState, useEffect, useCallback } from 'react';
import type { BillData } from '../components/BillForm';
import type { Category } from '../types/category';
import { getActiveAccount } from '../utils/storage';
import {
  BillTemplate,
  loadTemplates,
  addTemplate,
} from '../services/billTemplates';

export const useBillTemplates = (
  categories: Category[],
  showToast: (message: string) => void
) => {
  // ===== 快捷模板（一键记账） =====
  const [templates, setTemplates] = useState<BillTemplate[]>([]);

  const reloadTemplates = useCallback(async () => {
    const account = await getActiveAccount();
    if (!account) return;
    const list = await loadTemplates(account);
    setTemplates(list);
  }, []);

  useEffect(() => {
    reloadTemplates();
  }, [reloadTemplates]);

  // 将一笔账单保存为快捷模板
  const saveBillAsTemplate = useCallback(async (billData: BillData) => {
    const account = await getActiveAccount();
    if (!account) return;
    const category = categories.find(c => c.id === billData.category);
    await addTemplate(account, {
      name: billData.remark?.trim() || billData.categoryName,
      amount: billData.amount,
      categoryId: billData.category,
      categoryName: billData.categoryName,
      categoryIcon: category?.icon || 'icon-qianming',
      type: billData.type,
    });
    await reloadTemplates();
    showToast('已保存为快捷模板');
  }, [categories, reloadTemplates, showToast]);

  return { templates, reloadTemplates, saveBillAsTemplate };
};
