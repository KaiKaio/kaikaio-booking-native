import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  StyleSheet,
  TouchableOpacity,
  Text,
  Alert,
  Modal,
  TextInput,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
  ScrollView,
  RefreshControl,
} from 'react-native';
import request from '../request';
import { resolveAssetUrl } from '@/utils/serverConfig';
import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import Icon from 'react-native-vector-icons/MaterialIcons';
import { RootStackParamList } from '../types/navigation';
import { useUser } from '../context/UserContext';
import { updatePassword, updateAvatar, uploadAvatar, logout } from '../services/user';
import { useLocalLogout } from '../hooks/useLocalLogout';
import { setPublicKey, encryptWithOAEP } from '@/utils/encryption';
import { isSentryEnabled, showSentryFeedback } from '@/utils/sentry';
import { theme } from '@/theme';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getActiveAccount } from '@/utils/storage';
import {
  StreakData,
  isMotivationEnabled,
  loadStreakWithCache,
} from '../services/bookkeepingStreak';

const Account = () => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const { userInfo, loading, updateUserInfo, refreshUserInfo } = useUser();
  const performLocalLogout = useLocalLogout();

  // Modal states
  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [avatarModalVisible, setAvatarModalVisible] = useState(false);

  // Form states
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [avatarUrl, setAvatarUrl] = useState('');
  const [localAvatarUri, setLocalAvatarUri] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  // P3：连续记账天数（激励开关开启时展示）
  const [streak, setStreak] = useState<StreakData | null>(null);

  const loadStreak = useCallback(async () => {
    const account = await getActiveAccount();
    if (!account) return;
    if (!(await isMotivationEnabled(account))) {
      setStreak(null);
      return;
    }
    setStreak(await loadStreakWithCache(account));
  }, []);

  useEffect(() => {
    loadStreak();
  }, [loadStreak]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshUserInfo(true);
      await loadStreak();
    } catch (error) {
      console.error('刷新用户数据失败', error);
    } finally {
      setRefreshing(false);
    }
  };

  const handleLogout = async () => {
    try {
      // 通知服务端撤销当前 token；离线/弱网或服务端异常不阻断本地退出
      await logout();
    } catch (error) {
      console.warn('调用登出接口失败，继续清理本地登录状态', error);
    }
    await performLocalLogout();
  };

  // 获取公钥用于密码加密
  const fetchPublicKey = async () => {
    try {
      const res = await request('/api/user/public_key', { method: 'GET', noAuth: true });
      const pem = res?.data?.publicKey || res?.msg;
      if (pem) {
        return setPublicKey(pem);
      }
      return false;
    } catch (error) {
      console.error('获取公钥失败', error);
      return false;
    }
  };

  const compressImage = async (uri: string) => {
    try {
      const imageRef = await ImageManipulator.manipulate(uri)
        .resize({ width: 800 })
        .renderAsync();
      
      const saveResult = await imageRef.saveAsync({
        compress: 0.7,
        format: SaveFormat.JPEG
      });
      
      return saveResult.uri;
    } catch (error) {
      console.error('图片压缩失败', error);
      return uri; // 如果压缩失败，返回原图
    }
  };

  // 从相册选择图片
  const pickImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('权限提示', '需要相册权限才能选择头像');
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      if (!result.canceled && result.assets[0]) {
        const originalUri = result.assets[0].uri;
        const compressedUri = await compressImage(originalUri);
        setLocalAvatarUri(compressedUri);
        setAvatarUrl(''); // 清空 URL 输入
      }
    } catch (error) {
      console.error('选择图片失败', error);
      Alert.alert('错误', '选择图片失败，请重试');
    }
  };

  // 拍照
  const takePhoto = async () => {
    try {
      const { status } = await ImagePicker.requestCameraPermissionsAsync();
      if (status !== 'granted') {
        Alert.alert('权限提示', '需要相机权限才能拍照');
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      if (!result.canceled && result.assets[0]) {
        const originalUri = result.assets[0].uri;
        const compressedUri = await compressImage(originalUri);
        setLocalAvatarUri(compressedUri);
        setAvatarUrl(''); // 清空 URL 输入
      }
    } catch (error) {
      console.error('拍照失败', error);
      // iOS 模拟器没有摄像头，会抛出错误
      Alert.alert('提示', '当前设备不支持拍照，请使用相册或输入图片URL');
    }
  };

  // 修改密码
  const handleUpdatePassword = async () => {
    if (!oldPassword || !newPassword || !confirmPassword) {
      Alert.alert('提示', '请填写所有密码字段');
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert('提示', '两次输入的新密码不一致');
      return;
    }
    if (newPassword.length < 6) {
      Alert.alert('提示', '密码长度不能少于6位');
      return;
    }

    setSubmitting(true);
    try {
      const hasPublicKey = await fetchPublicKey();
      if (!hasPublicKey) {
        Alert.alert('错误', '获取加密公钥失败');
        setSubmitting(false);
        return;
      }

      const encryptedOldPassword = encryptWithOAEP(oldPassword);
      const encryptedNewPassword = encryptWithOAEP(newPassword);

      if (!encryptedOldPassword || !encryptedNewPassword) {
        Alert.alert('错误', '密码加密失败');
        setSubmitting(false);
        return;
      }

      const updateRes = await updatePassword({
        oldPassword: encryptedOldPassword,
        newPassword: encryptedNewPassword,
      });
      if (updateRes.code !== 200) {
        throw new Error(updateRes.msg || '密码修改失败');
      }

      setPasswordModalVisible(false);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      Alert.alert('成功', '密码修改成功');
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '修改失败';
      Alert.alert('错误', errorMsg);
    } finally {
      setSubmitting(false);
    }
  };

  // 修改头像
  const handleUpdateAvatar = async () => {
    // 优先使用本地选择的图片
    if (localAvatarUri) {
      setSubmitting(true);
      try {
        const res = await uploadAvatar(localAvatarUri);
        if (res.code !== 200 || !res.data?.url) {
          throw new Error(res.msg || '头像上传失败');
        }
        const updateRes = await updateAvatar({ avatar: res.data.url });
        if (updateRes.code !== 200) {
          throw new Error(updateRes.msg || '头像修改失败');
        }
        updateUserInfo({ avatar: res.data.url });
        setAvatarModalVisible(false);
        setLocalAvatarUri(null);
        setAvatarUrl('');
        Alert.alert('成功', '头像修改成功');
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : '上传失败';
        Alert.alert('错误', errorMsg);
      } finally {
        setSubmitting(false);
      }
      return;
    }

    // 使用 URL
    if (!avatarUrl.trim()) {
      Alert.alert('提示', '请选择图片或输入头像URL');
      return;
    }
    setSubmitting(true);
    try {
      const updateRes = await updateAvatar({ avatar: avatarUrl.trim() });
      if (updateRes.code !== 200) {
        throw new Error(updateRes.msg || '头像修改失败');
      }
      updateUserInfo({ avatar: avatarUrl.trim() });
      setAvatarModalVisible(false);
      setAvatarUrl('');
      Alert.alert('成功', '头像修改成功');
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : '修改失败';
      Alert.alert('错误', errorMsg);
    } finally {
      setSubmitting(false);
    }
  };

  const computedPreviewUri = () => {
    const joinAvatarUrl = avatarUrl ? resolveAssetUrl(avatarUrl) : null;
    const userInfoAvatar = resolveAssetUrl(userInfo?.avatar);

    return localAvatarUri || joinAvatarUrl || userInfoAvatar;
  };

  const avatarUri = resolveAssetUrl(userInfo?.avatar);
  const avatarInitial = (userInfo?.username?.trim()?.charAt(0) ?? '?').toUpperCase();
  // 头像 URL 失效（如旧服务器绝对地址、外部死链）时回退到首字母占位（issue #37）
  const [avatarLoadFailed, setAvatarLoadFailed] = useState(false);
  const [previewLoadFailed, setPreviewLoadFailed] = useState(false);
  const showAvatarInitial = !avatarUri || avatarLoadFailed;
  const previewUri = computedPreviewUri();
  // 本地选图（file://）不走网络，失败不回退首字母，避免误伤相册预览
  const showPreviewInitial = !previewUri || (previewLoadFailed && !localAvatarUri);

  if (loading && !refreshing) {
    return (
      <View style={styles.loadingContainer}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  }

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'bottom']}>
      <ScrollView
        style={styles.container}
        contentContainerStyle={styles.contentContainer}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[theme.colors.primary]}
            tintColor={theme.colors.primary}
          />
        }
      >
      {/* 用户信息卡片 */}
      <View style={styles.card}>
        {/* 头像区域 */}
        <TouchableOpacity
          style={styles.avatarSection}
          onPress={() => {
            setLocalAvatarUri(null);
            setAvatarUrl('');
            setAvatarLoadFailed(false);
            setPreviewLoadFailed(false);
            setAvatarModalVisible(true);
          }}
        >
          {showAvatarInitial ? (
            <View style={[styles.avatar, styles.avatarInitial]}>
              <Text style={styles.avatarInitialText}>{avatarInitial}</Text>
            </View>
          ) : (
            <Image
              source={{ uri: avatarUri as string }}
              style={styles.avatar}
              contentFit="cover"
              transition={200}
              onError={() => setAvatarLoadFailed(true)}
            />
          )}
          <View style={styles.avatarEditHint}>
            <Icon name="edit" size={16} color={theme.colors.text.inverse} />
          </View>
        </TouchableOpacity>

        {/* 用户名（登录名不支持修改） */}
        <View style={styles.infoRow}>
          <View style={styles.infoLeft}>
            <Icon name="person" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>用户名</Text>
          </View>
          <View style={styles.infoRight}>
            <Text style={styles.infoValue}>{userInfo?.username || '未设置'}</Text>
          </View>
        </View>

        {/* 修改密码 */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => setPasswordModalVisible(true)}
        >
          <View style={styles.infoLeft}>
            <Icon name="lock" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>修改密码</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 登录设备 */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('Sessions')}
        >
          <View style={styles.infoLeft}>
            <Icon name="devices" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>登录设备</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 账本管理（多账本入口） */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('Books')}
        >
          <View style={styles.infoLeft}>
            <Icon name="menu-book" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>账本管理</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 回收站（已删账单 30 天内可恢复） */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('Trash')}
        >
          <View style={styles.infoLeft}>
            <Icon name="delete-outline" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>回收站</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 账单 CSV 导入 / 导出 */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('BillTransfer')}
        >
          <View style={styles.infoLeft}>
            <Icon name="import-export" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>数据导入导出</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 全量数据备份与恢复 */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('BackupRestore')}
        >
          <View style={styles.infoLeft}>
            <Icon name="backup" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>数据备份与恢复</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>

        {/* 我的笔记 */}
        <TouchableOpacity
          style={styles.infoRow}
          onPress={() => navigation.navigate('Notes')}
        >
          <View style={styles.infoLeft}>
            <Icon name="notes" size={24} color={theme.colors.primary} />
            <Text style={styles.infoLabel}>我的笔记</Text>
          </View>
          <View style={styles.infoRight}>
            <Icon name="chevron-right" size={24} color={theme.colors.text.placeholder} />
          </View>
        </TouchableOpacity>
      </View>

      {/* P3：记账习惯激励（连记天数轻展示） */}
      {!!streak && (streak.currentStreak > 0 || streak.totalDays > 0) && (
        <View style={styles.streakCard}>
          <View style={styles.streakItem}>
            <Text style={styles.streakValue}>🔥 {streak.currentStreak}</Text>
            <Text style={styles.streakLabel}>连续记账(天)</Text>
          </View>
          <View style={styles.streakDivider} />
          <View style={styles.streakItem}>
            <Text style={styles.streakValue}>{streak.longestStreak}</Text>
            <Text style={styles.streakLabel}>最长连记(天)</Text>
          </View>
          <View style={styles.streakDivider} />
          <View style={styles.streakItem}>
            <Text style={styles.streakValue}>{streak.totalDays}</Text>
            <Text style={styles.streakLabel}>累计记账(天)</Text>
          </View>
        </View>
      )}

      {/* 周期账单入口 */}
      <TouchableOpacity
        style={styles.aboutButton}
        onPress={() => navigation.navigate('RecurringBills')}
      >
        <Icon name="repeat" size={20} color={theme.colors.text.primary} />
        <Text style={styles.aboutText}>周期账单</Text>
      </TouchableOpacity>

      {/* 个性化按钮 */}
      <TouchableOpacity
        style={styles.aboutButton}
        onPress={() => navigation.navigate('Personalization')}
      >
        <Icon name="tune" size={20} color={theme.colors.text.primary} />
        <Text style={styles.aboutText}>个性化</Text>
      </TouchableOpacity>

      {/* 关于按钮 */}
      <TouchableOpacity
        style={styles.aboutButton}
        onPress={() => navigation.navigate('About')}
      >
        <Icon name="info-outline" size={20} color={theme.colors.text.primary} />
        <Text style={styles.aboutText}>关于</Text>
      </TouchableOpacity>

      {/* 意见反馈入口：唤起 Sentry 用户反馈表单（DSN 未配置时隐藏） */}
      {isSentryEnabled() && (
        <TouchableOpacity
          style={styles.aboutButton}
          onPress={showSentryFeedback}
        >
          <Icon name="chat-bubble-outline" size={20} color={theme.colors.text.primary} />
          <Text style={styles.aboutText}>意见反馈</Text>
        </TouchableOpacity>
      )}

      {/* 退出登录按钮 */}
      <TouchableOpacity style={styles.logoutButton} onPress={handleLogout}>
        <Icon name="logout" size={20} color={theme.colors.text.primary} />
        <Text style={styles.logoutText}>退出登录</Text>
      </TouchableOpacity>
      </ScrollView>

      {/* 修改密码 Modal */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={passwordModalVisible}
        onRequestClose={() => setPasswordModalVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>修改密码</Text>
            <TextInput
              style={styles.input}
              placeholder="请输入旧密码"
              placeholderTextColor={theme.colors.text.placeholder}
              value={oldPassword}
              onChangeText={setOldPassword}
              secureTextEntry
            />
            <TextInput
              style={styles.input}
              placeholder="请输入新密码"
              placeholderTextColor={theme.colors.text.placeholder}
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
            />
            <TextInput
              style={styles.input}
              placeholder="请确认新密码"
              placeholderTextColor={theme.colors.text.placeholder}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => {
                  setPasswordModalVisible(false);
                  setOldPassword('');
                  setNewPassword('');
                  setConfirmPassword('');
                }}
              >
                <Text style={styles.cancelButtonText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton]}
                onPress={handleUpdatePassword}
                disabled={submitting}
              >
                <Text style={styles.confirmButtonText}>
                  {submitting ? '提交中...' : '确认'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* 修改头像 Modal */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={avatarModalVisible}
        onRequestClose={() => setAvatarModalVisible(false)}
      >
        <KeyboardAvoidingView
          style={styles.modalOverlay}
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        >
          <View style={[styles.modalContent]}>
            <Text style={styles.modalTitle}>修改头像</Text>
            
            {/* 头像预览 */}
            {
              showPreviewInitial ? (
                <View style={[styles.avatarPreview, styles.avatarInitial]}>
                  <Text style={styles.avatarInitialText}>{avatarInitial}</Text>
                </View>
              ) : (
                <Image
                  source={ computedPreviewUri() as string }
                  style={styles.avatarPreview}
                  contentFit="cover"
                  onError={() => setPreviewLoadFailed(true)}
                />
              )
            }

            {/* 选择图片按钮 */}
            <View style={styles.imagePickerButtons}>
              <TouchableOpacity style={styles.pickerButton} onPress={pickImage}>
                <Icon name="photo-library" size={24} color={theme.colors.primary} />
                <Text style={styles.pickerButtonText}>从相册选择</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.pickerButton} onPress={takePhoto}>
                <Icon name="camera-alt" size={24} color={theme.colors.primary} />
                <Text style={styles.pickerButtonText}>拍照</Text>
              </TouchableOpacity>
            </View>

            <Text style={styles.dividerText}>或输入图片URL</Text>
            
            <TextInput
              style={styles.input}
              placeholder="请输入头像图片URL"
              placeholderTextColor={theme.colors.text.placeholder}
              value={avatarUrl}
              onChangeText={(text) => {
                setAvatarUrl(text);
                setLocalAvatarUri(null); // 输入 URL 时清除本地图片
              }}
              autoCapitalize="none"
              autoCorrect={false}
            />
            
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => {
                  setAvatarModalVisible(false);
                  setAvatarUrl('');
                  setLocalAvatarUri(null);
                }}
              >
                <Text style={styles.cancelButtonText}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton]}
                onPress={handleUpdateAvatar}
                disabled={submitting}
              >
                <Text style={styles.confirmButtonText}>
                  {submitting ? '上传中...' : '确认'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
};

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  container: {
    flex: 1,
    backgroundColor: theme.colors.background.default,
  },
  contentContainer: {
    padding: 16,
    paddingBottom: 40,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: theme.colors.background.default,
  },
  card: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 20,
    marginBottom: 16,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  avatarSection: {
    alignItems: 'center',
    marginBottom: 24,
    position: 'relative',
  },
  avatar: {
    width: 100,
    height: 100,
    borderRadius: 50,
    backgroundColor: theme.colors.background.neutral,
  },
  avatarInitial: {
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: theme.colors.primary,
  },
  avatarInitialText: {
    fontSize: 36,
    fontWeight: '600',
    color: theme.colors.text.inverse,
  },
  avatarEditHint: {
    position: 'absolute',
    bottom: 0,
    right: '35%',
    backgroundColor: theme.colors.primary,
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: theme.colors.background.paper,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 16,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  infoLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  infoLabel: {
    fontSize: 16,
    color: theme.colors.text.primary,
    marginLeft: 12,
  },
  infoRight: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  infoValue: {
    fontSize: 16,
    color: theme.colors.text.secondary,
    marginRight: 8,
  },
  streakCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: theme.colors.background.paper,
    borderRadius: 12,
    paddingVertical: 16,
    marginBottom: 12,
    shadowColor: theme.colors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.1,
    shadowRadius: 8,
    elevation: 3,
  },
  streakItem: {
    flex: 1,
    alignItems: 'center',
  },
  streakDivider: {
    width: 1,
    height: 28,
    backgroundColor: theme.colors.border,
  },
  streakValue: {
    fontSize: 18,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: 4,
  },
  streakLabel: {
    fontSize: 12,
    color: theme.colors.text.placeholder,
  },
  aboutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.paper,
    paddingVertical: 16,
    borderRadius: 12,
    marginBottom: 12,
  },
  aboutText: {
    fontSize: 16,
    color: theme.colors.text.primary,
    marginLeft: 8,
  },
  logoutButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.background.paper,
    paddingVertical: 16,
    borderRadius: 12,
    marginTop: 8,
  },
  logoutText: {
    fontSize: 16,
    color: theme.colors.text.primary,
    marginLeft: 8,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    backgroundColor: theme.colors.background.paper,
    borderRadius: 16,
    padding: 24,
    width: '90%',
    maxWidth: 380,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '600',
    color: theme.colors.text.primary,
    marginBottom: 20,
    textAlign: 'center',
  },
  input: {
    width: '100%',
    height: 50,
    borderWidth: 1.5,
    borderColor: theme.colors.border,
    borderRadius: 8,
    backgroundColor: theme.colors.background.neutral,
    marginBottom: 16,
    paddingHorizontal: 16,
    fontSize: 16,
    color: theme.colors.text.primary,
  },
  avatarPreview: {
    width: 100,
    height: 100,
    borderRadius: 50,
    alignSelf: 'center',
    marginBottom: 16,
    backgroundColor: theme.colors.background.neutral,
  },
  imagePickerButtons: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginBottom: 16,
  },
  pickerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 20,
    borderRadius: 8,
    backgroundColor: theme.colors.background.neutral,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  pickerButtonText: {
    marginLeft: 8,
    fontSize: 14,
    color: theme.colors.text.primary,
  },
  dividerText: {
    textAlign: 'center',
    color: theme.colors.text.placeholder,
    marginBottom: 12,
    fontSize: 14,
  },
  modalButtons: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
  },
  modalButton: {
    flex: 1,
    height: 48,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginHorizontal: 6,
  },
  cancelButton: {
    backgroundColor: theme.colors.background.neutral,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  cancelButtonText: {
    fontSize: 16,
    color: theme.colors.text.secondary,
  },
  confirmButton: {
    backgroundColor: theme.colors.primary,
  },
  confirmButtonText: {
    fontSize: 16,
    color: theme.colors.text.inverse,
    fontWeight: '600',
  },
});

export default Account;
