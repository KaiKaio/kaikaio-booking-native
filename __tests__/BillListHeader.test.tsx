import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

import BillListHeader from '../components/BillListHeader';

jest.mock('react-native-reanimated', () => require('react-native-reanimated/mock'));

jest.mock('react-native-vector-icons/MaterialIcons', () => ({
  __esModule: true,
  default: () => null,
}));

describe('BillListHeader', () => {
  it('传入 summary 渲染不抛错', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <BillListHeader
          summary={{ totalExpense: 100, totalIncome: 200 }}
          orderBy="DESC"
          onToggleOrder={jest.fn()}
          selectedTypeIdName="全部"
          currentDate="2026-12"
          onOpenTypePicker={jest.fn()}
          onOpenDatePicker={jest.fn()}
          insetsTop={0}
          bookName="默认账本"
          onOpenBooks={jest.fn()}
        />
      );
    });

    expect(renderer.toJSON()).not.toBeNull();

    await act(async () => { renderer.unmount(); });
  });
});
