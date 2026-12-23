/**
 * @format
 */

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import App from '../App';

// 预加载 gesture-handler 的懒加载依赖，避免渲染期异步 import 落到 teardown 之后
require('react-native-gesture-handler');

// 在启用 fake timers 前保存真实的 setImmediate，避免冲刷段被假定时器挂起
const realSetImmediate = setImmediate;

// Mock services
jest.mock('../services/bill', () => ({
  getBillList: jest.fn(() => Promise.resolve({ code: 200, data: { list: [], totalExpense: 0, totalIncome: 0 } })),
  getBillStatistics: jest.fn(() => Promise.resolve({ code: 200, data: { total_expense: 0, total_income: 0 } })),
  addBill: jest.fn(),
  updateBill: jest.fn(),
  deleteBill: jest.fn(),
}));

// Mock request
jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(() => Promise.resolve({ code: 200, data: { list: [] } })),
}));

// Mock AsyncStorage
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
}));

test('renders correctly', async () => {
  jest.useFakeTimers();
  let renderer: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<App />);
  });
  await act(async () => {
    jest.runAllTimers();
  });
  // 冲刷残留的微任务/宏任务，确保懒加载 import 完成
  await act(async () => {
    await new Promise((resolve) => realSetImmediate(resolve));
    jest.runAllTimers();
  });
  renderer!.unmount();
  jest.useRealTimers();
});
