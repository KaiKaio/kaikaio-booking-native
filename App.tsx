import React from 'react';
import { Modal, StyleSheet } from 'react-native';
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
import Sessions from './pages/Sessions';
import Books from './pages/Books';
import Trash from './pages/Trash';
import BillTransfer from './pages/BillTransfer';
import BackupRestore from './pages/BackupRestore';
import Notes from './pages/Notes';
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
import { BookProvider } from './context/BookContext';
import { useReminderScheduler } from './hooks/useReminderScheduler';
import ErrorBoundary from './components/ErrorBoundary';
import { FeedbackWidget } from '@sentry/react-native';
import {
  registerFeedbackToggle,
  sentryFeedbackWidgetOptions,
  sentryNavigationIntegration,
} from './utils/sentry';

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

  const [feedbackVisible, setFeedbackVisible] = React.useState(false);

  // 「我的 → 意见反馈」触发时由 utils/sentry 通知打开 App 内挂载的 FeedbackWidget
  React.useEffect(() => registerFeedbackToggle(() => setFeedbackVisible(true)), []);

  // 同步每晚记账提醒的本地通知计划
  useReminderScheduler();

  if (__DEV__) {
    global.storage = AsyncStorage;
  }

  return (
    <ErrorBoundary onRelogin={() => resetToLogin()}>
    <GestureHandlerRootView style={styles.container}>
      <SafeAreaProvider>
        <CategoryProvider>
          <UserProvider>
            <BookProvider>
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
              <Stack.Screen
                name="Sessions"
                component={Sessions}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="Books"
                component={Books}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="Trash"
                component={Trash}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="BillTransfer"
                component={BillTransfer}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen
                name="BackupRestore"
                component={BackupRestore}
                options={{
                  headerShown: false,
                  animation: 'slide_from_right',
                }}
              />
              <Stack.Screen name="Notes" component={Notes} options={{ headerShown: false, animation: 'slide_from_right' }} />
            </Stack.Navigator>
            </NavigationContainer>
            </BookProvider>
          </UserProvider>
        </CategoryProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
    {feedbackVisible && (
      <Modal
        visible
        transparent
        animationType="fade"
        onRequestClose={() => setFeedbackVisible(false)}
      >
        <FeedbackWidget
          {...sentryFeedbackWidgetOptions}
          onFormClose={() => setFeedbackVisible(false)}
        />
      </Modal>
    )}
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
});

export default App;