import React from 'react';
import {
  createBottomTabNavigator,
  BottomTabBarProps,
  BottomTabNavigationProp,
} from '@react-navigation/bottom-tabs';
import { useNavigation } from '@react-navigation/native';
import TabBar from './TabBar';
import List from './List';
import Account from './Account';
import Statistics from './Statistics';
import { MainTabParamList } from '../types/navigation';
import MainOverlays from './MainOverlays';
import ErrorBoundary from '../components/ErrorBoundary';
import { resetToLogin } from '../utils/navigationRef';

const Tab = createBottomTabNavigator<MainTabParamList>();

const renderTabBar = (props: BottomTabBarProps) => <TabBar {...props} />;

// 每个 Tab 页面各自包一层错误边界：单页渲染错误只降级当前 Tab，不拖垮整个 App。
// resetKey 固定为 tab 名，切换 tab 时对应边界自然复位（切走再切回即重试）。
const TabBoundary = ({ resetKey, children }: { resetKey: string; children: React.ReactNode }) => {
  const navigation = useNavigation<BottomTabNavigationProp<MainTabParamList>>();
  const handleResetToHome = React.useCallback(() => {
    navigation.navigate('List');
  }, [navigation]);

  return (
    <ErrorBoundary
      resetKey={resetKey}
      onResetToHome={handleResetToHome}
      onRelogin={resetToLogin}
    >
      {children}
    </ErrorBoundary>
  );
};

const ListTab = () => (
  <TabBoundary resetKey="List">
    <List />
  </TabBoundary>
);

const StatisticsTab = () => (
  <TabBoundary resetKey="Statistics">
    <Statistics />
  </TabBoundary>
);

const AccountTab = () => (
  <TabBoundary resetKey="Account">
    <Account />
  </TabBoundary>
);

const Main = () => {
  return (
    <>
      <Tab.Navigator
        tabBar={renderTabBar}
        screenOptions={{ headerShown: false }}
        initialRouteName="List"
      >
        <Tab.Screen name="List" component={ListTab} />
        <Tab.Screen name="Statistics" component={StatisticsTab} />
        <Tab.Screen name="Account" component={AccountTab} />
      </Tab.Navigator>
      <MainOverlays />
    </>
  );
};

export default Main;
