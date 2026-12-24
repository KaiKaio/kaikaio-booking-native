import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import * as Sentry from '@sentry/react-native';
import { recordCrash } from '../utils/crashLogger';

// ===== 全局渲染错误边界 =====
//
// 捕获组件树渲染期异常：同步上报 Sentry 并记录到本地崩溃日志后展示降级界面，
// 避免一次渲染错误直接导致 App 闪退且无迹可查。

interface ErrorBoundaryProps {
  children: React.ReactNode;
  /** 变化时重置 error 状态（如当前路由名、用户 id） */
  resetKey?: string | number;
  /** 自定义「重试」行为之外的出口：回首页 */
  onResetToHome?: () => void;
  /** 自定义「重试」行为之外的出口：重新登录 */
  onRelogin?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export default class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    // 上报 Sentry（未初始化时自动降级为 no-op），附带组件栈便于定位渲染异常位置
    Sentry.captureException(error, { extra: { componentStack: errorInfo.componentStack } });
    void recordCrash({
      kind: 'boundary',
      message: `${error.name}: ${error.message}`,
      stack: error.stack,
      componentStack: errorInfo.componentStack ?? undefined,
    });
    console.error('ErrorBoundary caught:', error, errorInfo.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  handleRetry = () => {
    this.setState({ error: null });
  };

  render() {
    const { error } = this.state;
    const { onResetToHome, onRelogin } = this.props;
    if (!error) {
      return this.props.children;
    }

    return (
      <View style={styles.container}>
        <Text style={styles.title}>页面出了点问题</Text>
        <Text style={styles.message} numberOfLines={6}>
          {error.message}
        </Text>
        <Text style={styles.hint}>错误已记录，可在「我的 → Debug Tools → 崩溃日志」查看详情</Text>
        <TouchableOpacity style={styles.button} onPress={this.handleRetry}>
          <Text style={styles.buttonText}>重试</Text>
        </TouchableOpacity>
        {(onResetToHome || onRelogin) && (
          <View style={styles.row}>
            {onResetToHome && (
              <TouchableOpacity style={styles.button} onPress={onResetToHome}>
                <Text style={styles.buttonText}>回首页</Text>
              </TouchableOpacity>
            )}
            {onRelogin && (
              <TouchableOpacity style={styles.button} onPress={onRelogin}>
                <Text style={styles.buttonText}>重新登录</Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>
    );
  }
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#ffffff',
    paddingHorizontal: 24,
  },
  title: {
    fontSize: 18,
    fontWeight: '600',
    color: '#1f2329',
    marginBottom: 12,
  },
  message: {
    fontSize: 13,
    color: '#646a73',
    textAlign: 'center',
    marginBottom: 8,
  },
  hint: {
    fontSize: 12,
    color: '#8f959e',
    textAlign: 'center',
    marginBottom: 24,
  },
  button: {
    paddingHorizontal: 40,
    paddingVertical: 12,
    borderRadius: 8,
    backgroundColor: '#2a7de1',
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '600',
    color: '#ffffff',
  },
  row: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 12,
  },
});
