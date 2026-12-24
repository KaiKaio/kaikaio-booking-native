import { Alert, Platform, ToastAndroid } from 'react-native';
import { showToast } from '../utils/toast';

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  ToastAndroid: { show: jest.fn(), SHORT: 'short' },
  Alert: { alert: jest.fn() },
}));

describe('Toast', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("Platform.OS = 'android' 时用 ToastAndroid.show 展示轻提示", () => {
    (Platform as { OS: string }).OS = 'android';
    showToast('x');
    expect(ToastAndroid.show).toHaveBeenCalledTimes(1);
    expect(ToastAndroid.show).toHaveBeenCalledWith('x', ToastAndroid.SHORT);
    expect(Alert.alert).not.toHaveBeenCalled();
  });

  it("Platform.OS = 'ios' 时用 Alert.alert('提示', message) 展示轻提示", () => {
    (Platform as { OS: string }).OS = 'ios';
    showToast('x');
    expect(Alert.alert).toHaveBeenCalledTimes(1);
    expect(Alert.alert).toHaveBeenCalledWith('提示', 'x');
    expect(ToastAndroid.show).not.toHaveBeenCalled();
  });
});
