import { useCallback } from 'react';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../types/navigation';
import { useUser } from '../context/UserContext';
import { useCategory } from '../context/CategoryContext';
import { useBook } from '../context/BookContext';
import { clearLocalSessionData } from '../utils/session';

/**
 * 清理本地登录态并回到登录页。
 * 仅处理本地清理与导航，不调用远程接口。
 */
export function useLocalLogout() {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { resetUserInfo } = useUser();
  const { resetCategories } = useCategory();
  const { resetBooks } = useBook();

  return useCallback(async () => {
    try {
      await clearLocalSessionData();
    } catch (error) {
      console.error('清除本地数据失败', error);
    }
    resetUserInfo();
    resetCategories();
    resetBooks();
    navigation.reset({
      index: 0,
      routes: [{ name: 'Login' }],
    });
  }, [navigation, resetUserInfo, resetCategories, resetBooks]);
}
