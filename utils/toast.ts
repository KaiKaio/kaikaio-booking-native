import { Alert, Platform, ToastAndroid } from 'react-native';

/** 统一轻提示：Android 用系统 Toast，iOS 用 Alert（与原三份实现逐字一致） */
export const showToast = (message: string): void => {
  if (Platform.OS === 'android') {
    ToastAndroid.show(message, ToastAndroid.SHORT);
  } else {
    Alert.alert('提示', message);
  }
};
