import React, { createContext, useContext, useState, ReactNode, useEffect, useCallback, useMemo } from 'react';
import { Category } from '../types/category';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { LoadingScreen } from '../components/LoadingScreen';
import { listCategories } from '@/services/category'
import { getCategoriesCacheKey, getActiveAccount } from '@/utils/storage';
import { getAuthToken } from '@/utils/authStorage';

interface CategoryContextType {
  categories: Category[];
  getCategoryIcon: (name: string) => string;
  getCategoryName: (id: number) => string;
  getCategoryItem: (id: number) => Category | null;
  refreshCategories: () => Promise<void>;
  resetCategories: () => void;
  isReady: boolean;
}

const DEFAULT_CATEGORIES: Category[] = [];

const CategoryContext = createContext<CategoryContextType | undefined>(undefined);

export const CategoryProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [categories, setCategories] = useState<Category[]>(DEFAULT_CATEGORIES);
  const [isReady, setIsReady] = useState(false);

  const refreshCategories = useCallback(async () => {
    try {
      const token = await getAuthToken();
      if (!token) {
        setCategories(DEFAULT_CATEGORIES);
        setIsReady(true);
        return;
      }

      const res = await listCategories();
      const list = res?.data?.list || [];
      if (res.code === 200 && list?.length) {
        const mappedList = list.map((item: Category) => ({
          id: item.id,
          name: item.name,
          type: item.type,
          background_color: item?.background_color,
          icon: item.icon,
          user_id: item.user_id,
        }));
        setCategories(mappedList);
        // 缓存到本地存储（按账号隔离）
        const account = await getActiveAccount();
        if (account) {
          await AsyncStorage.setItem(getCategoriesCacheKey(account), JSON.stringify(mappedList));
        }
      }
    } catch (error) {
      console.error('Failed to fetch categories:', error);
    } finally {
      setIsReady(true);
    }
  }, []);

  useEffect(() => {
    const initializeCategories = async () => {
      try {
        const token = await getAuthToken();
        if (!token) {
          setCategories(DEFAULT_CATEGORIES);
          setIsReady(true);
          return;
        }

        // 尝试从缓存读取数据（按账号隔离，不读遗留全局 key）
        const account = await getActiveAccount();
        const cachedData = account
          ? await AsyncStorage.getItem(getCategoriesCacheKey(account))
          : null;
        if (cachedData) {
          const parsedCategories = JSON.parse(cachedData);
          setCategories(parsedCategories);
          setIsReady(true);
          console.log('Loaded categories from cache');
        }
      } catch (error) {
        console.error('Failed to load categories from cache:', error);
      }

      // 后台获取最新数据（有 token 才尝试）
      refreshCategories();
    };

    initializeCategories();
  }, [refreshCategories]);

  const getCategoryIcon = useCallback((name: string) => {
    const category = categories.find(c => c.name === name);
    return category ? category.icon : '💰';
  }, [categories]);

  const getCategoryName = useCallback((id: number) => {
    const category = categories.find(c => c.id === id);
    return category ? category.name : '其他';
  }, [categories]);

  const getCategoryItem = useCallback((id: number) => {
    const category = categories.find(c => c.id === id);
    return category ? category : null;
  }, [categories]);

  const resetCategories = useCallback(() => {
    setCategories(DEFAULT_CATEGORIES);
    setIsReady(true);
  }, []);

  const value = useMemo(
    () => ({ categories, getCategoryIcon, getCategoryName, getCategoryItem, refreshCategories, resetCategories, isReady }),
    [categories, getCategoryIcon, getCategoryName, getCategoryItem, refreshCategories, resetCategories, isReady],
  );

  return (
    <CategoryContext.Provider value={value}>
      {isReady ? children : <LoadingScreen />}
    </CategoryContext.Provider>
  );
};

export const useCategory = () => {
  const context = useContext(CategoryContext);
  if (!context) {
    throw new Error('useCategory must be used within a CategoryProvider');
  }
  return context;
};
