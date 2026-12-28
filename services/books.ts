import AsyncStorage from '@react-native-async-storage/async-storage';
import request from '../request';
import { clearBookBillMonthCaches, getActiveAccount } from '../utils/storage';


// ===== 多账本（issue #28） =====
// book_id 语义：整数，0 = 默认账本（虚拟账本，books 表无 id=0 行）

export const DEFAULT_BOOK_ID = 0;
export const DEFAULT_BOOK_NAME = '默认账本';

export interface Book {
  id: number;
  name: string;
}

export interface DeleteBookResult {
  movedBills: number;
  deleted: number;
}

interface BooksResponse<T = unknown> {
  code: number;
  msg?: string;
  data?: T;
}

// 当前选中账本按账号隔离持久化
const CURRENT_BOOK_PREFIX = 'current_book_user';

export const getCurrentBookStorageKey = (account: string) =>
  `${CURRENT_BOOK_PREFIX}:${account}`;

export async function loadCurrentBookId(account: string): Promise<number> {
  if (!account) return DEFAULT_BOOK_ID;
  try {
    const raw = await AsyncStorage.getItem(getCurrentBookStorageKey(account));
    const parsed = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_BOOK_ID;
  } catch (error) {
    return DEFAULT_BOOK_ID;
  }
}

export async function saveCurrentBookId(account: string, bookId: number): Promise<void> {
  if (!account) return;
  try {
    const normalized = Number.isFinite(bookId) && bookId > 0 ? bookId : DEFAULT_BOOK_ID;
    await AsyncStorage.setItem(getCurrentBookStorageKey(account), String(normalized));
  } catch (error) {
    console.error('Failed to save current book id', error);
  }
}

/**
 * 账本列表：后端不含默认账本，前端在头部合成 { id: 0, name: '默认账本' }
 */
export async function fetchBooks(): Promise<Book[]> {
  const res: BooksResponse<Book[] | { list?: Book[] }> = await request('/api/books/list', {
    method: 'GET',
    raw: true,
  });
  if (!res || res.code !== 200) {
    throw new Error(res?.msg || '获取账本列表失败');
  }
  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data?.list)
      ? res.data!.list!
      : [];
  const books = rawList
    .filter(item => item && Number.isFinite(Number(item.id)) && Number(item.id) > 0)
    .map(item => ({ id: Number(item.id), name: String(item.name ?? '') }));
  return [{ id: DEFAULT_BOOK_ID, name: DEFAULT_BOOK_NAME }, ...books];
}

export async function addBook(name: string): Promise<Book | null> {
  const res: BooksResponse<Book> = await request('/api/books/add', {
    method: 'POST',
    body: JSON.stringify({ name }),
  });
  return res?.data ?? null;
}

export async function updateBook(id: number, name: string): Promise<unknown> {
  return request('/api/books/update', {
    method: 'POST',
    body: JSON.stringify({ id, name }),
  });
}

export async function deleteBook(id: number): Promise<DeleteBookResult> {
  const res: BooksResponse<Partial<DeleteBookResult>> = await request('/api/books/delete', {
    method: 'POST',
    body: JSON.stringify({ id }),
  });
  const movedBills = Number(res?.data?.movedBills);
  const deleted = Number(res?.data?.deleted);
  const result = {
    movedBills: Number.isFinite(movedBills) ? movedBills : 0,
    deleted: Number.isFinite(deleted) ? deleted : 1,
  };

  try {
    const account = await getActiveAccount();
    if (account) {
      await clearBookBillMonthCaches(account, id);
    }
  } catch (error) {
    console.error('Failed to clear book month cache', error);
  }

  return result;
}
