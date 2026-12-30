jest.mock('../request', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import request from '../request';
import {
  deleteBill,
  moveBillToBook,
  restoreBill,
  updateBill,
} from '../services/bill';

const mockRequest = request as jest.Mock;

describe('账单服务 base_version 契约（issue #58）', () => {
  beforeEach(() => {
    mockRequest.mockReset();
    mockRequest.mockResolvedValue({ code: 200, data: null });
  });

  it('updateBill 原样序列化 params（含 base_version）', async () => {
    await updateBill({
      id: 7,
      amount: 1,
      type_id: 1,
      type_name: 't',
      date: 1,
      pay_type: 1,
      base_version: 3,
    });

    expect(mockRequest).toHaveBeenCalledWith('/api/bill/update', {
      method: 'POST',
      body: JSON.stringify({
        id: 7,
        amount: 1,
        type_id: 1,
        type_name: 't',
        date: 1,
        pay_type: 1,
        base_version: 3,
      }),
    });
    expect(JSON.parse(mockRequest.mock.calls[0][1].body)).toEqual(
      expect.objectContaining({ id: 7, base_version: 3 })
    );
  });

  it('deleteBill 带 baseVersion 时 body 含 base_version，未传时不出现', async () => {
    await deleteBill(9, { baseVersion: 2 });
    expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/bill/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 9, base_version: 2 }),
    });

    await deleteBill(9);
    expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/bill/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 9 }),
    });
  });

  it('deleteBill raw 选项照旧透传', async () => {
    await deleteBill(9, { raw: true });
    expect(mockRequest).toHaveBeenCalledWith('/api/bill/delete', {
      method: 'POST',
      body: JSON.stringify({ id: 9 }),
      raw: true,
    });
  });

  it('moveBillToBook 带/不带 baseVersion 的 body', async () => {
    await moveBillToBook(9, 3, 2);
    expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/bill/moveBook', {
      method: 'POST',
      body: JSON.stringify({ id: 9, book_id: 3, base_version: 2 }),
    });

    await moveBillToBook(9, 3);
    expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/bill/moveBook', {
      method: 'POST',
      body: JSON.stringify({ id: 9, book_id: 3 }),
    });
  });

  it('restoreBill 带/不带 baseVersion 的 body 及返回值', async () => {
    mockRequest.mockResolvedValueOnce({ code: 200, data: { id: 9, version: 3 } });
    const restored = await restoreBill(9, 2);
    expect(mockRequest).toHaveBeenNthCalledWith(1, '/api/bill/restore', {
      method: 'POST',
      body: JSON.stringify({ id: 9, base_version: 2 }),
    });
    expect(restored).toEqual({ id: 9, version: 3 });

    await restoreBill(9);
    expect(mockRequest).toHaveBeenNthCalledWith(2, '/api/bill/restore', {
      method: 'POST',
      body: JSON.stringify({ id: 9 }),
    });
  });
});
