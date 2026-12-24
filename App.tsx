import React from 'react';
import { StyleSheet } from 'react-native';
import Constants from 'expo-constants';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Login from './pages/Login';
import Main from './pages/Main';
import CategoryEdit from './pages/CategoryEdit';
import CategoryDetails from './pages/CategoryDetails';
import About from './pages/About';
import ServerAddress from './pages/ServerAddress';
import DebugTools from './pages/DebugTools';
import Personalization from './pages/Personalization';
import RecurringBills from './pages/RecurringBills';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getAuthToken, migrateLegacyAuth } from './utils/authStorage';
import { loadServerConfig, isServerConfigured } from './utils/serverConfig';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
// 导入公共类型定义
import { RootStackParamList } from './types/navigation';
import { navigationRef, resetToLogin } from './utils/navigationRef';
import { CategoryProvider } from './context/CategoryContext';
import { UserProvider } from './context/UserContext';
import { useReminderScheduler } from './hooks/useReminderScheduler';
import ErrorBoundary from './components/ErrorBoundary';
import { sentryNavigationIntegration } from './utils/sentry';
// Sentry 反馈表单的渲染载体：挂载后 showFeedbackWidget() 才能唤起弹窗（SDK 根导出未包含，走包内路径）
import { FeedbackWidgetProvider } from '@sentry/react-native/dist/js/feedback/FeedbackWidgetProvider';

const Stack = createNativeStackNavigator<RootStackParamList>();

function AuthLoading({ navigation }: { navigation: NativeStackNavigationProp<any> }) {
  React.useEffect(() => {
    const checkToken = async () => {
      await loadServerConfig();
      await migrateLegacyAuth();
      if (!isServerConfigured()) {
        navigation.replace('ServerAddress');
        return;
      }
      const token = await getAuthToken();
      if (token) {
        navigation.replace('Main');
      } else {
        navigation.replace('Login');
      }
    };
    checkToken();
  }, [navigation]);
  return null;
}

function App() {
  console.log('App is running with Expo support!', Constants.deviceName);

  // 同步每晚记账提醒的本地通知计划
  useReminderScheduler();

  if (__DEV__) {
    global.storage = AsyncStorage;
  }

  return (
    <ErrorBoundary onRelogin={() => resetToLogin()}>
    <FeedbackWidgetProvider>
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <CategoryProvider>
          <UserProvider>
            <NavigationContainer
              ref={navigationRef}
              onReady={() => sentryNavigationIntegration.registerNavigationContainer(navigationRef)}
            >
            <Stack.Navigator 
              initialRouteName="AuthLoading" 
              screenOptions={{ 
                headerShown: false,
                animation: 'flip'
              }}
            >
              <Stack.Screen name="AuthLoading" component={AuthLoading} />
              <Stack.Screen name="ServerAddress" component={ServerAddress} options={{ headerShown: false }} />
              <Stack.Screen name="Login" component={Login} />
              <Stack.Screen name="Main" component={Main} />
              <Stack.Screen 
                name="CategoryEdit" 
                component={CategoryEdit}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen 
                name="CategoryDetails" 
                component={CategoryDetails}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen 
                name="About" 
                component={About}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              {__DEV__ && (
                <Stack.Screen 
                  name="DebugTools" 
                  component={DebugTools}
                  options={{
                    headerShown: false,
                    animation: 'slide_from_right',
                  }}
                />
              )}
              <Stack.Screen 
                name="Personalization" 
                component={Personalization}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen 
                name="RecurringBills" 
                component={RecurringBills}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
            </Stack.Navigator>
            </NavigationContainer>
          </UserProvider>
        </CategoryProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
    </FeedbackWidgetProvider>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

export default App;