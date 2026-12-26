import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  ReactNode,
} from 'react';
import { getActiveAccount } from '../utils/storage';
import {
  Book,
  DEFAULT_BOOK_ID,
  DEFAULT_BOOK_NAME,
  fetchBooks,
  loadCurrentBookId,
  saveCurrentBookId,
} from '../services/books';

interface BookContextType {
  books: Book[];
  currentBookId: number;
  currentBookName: string;
  booksLoading: boolean;
  isReady: boolean;
  refreshBooks: () => Promise<Book[]>;
  selectBook: (bookId: number) => Promise<void>;
  resetBooks: () => void;
}

const DEFAULT_BOOK: Book = { id: DEFAULT_BOOK_ID, name: DEFAULT_BOOK_NAME };

const DEFAULT_CONTEXT: BookContextType = {
  books: [DEFAULT_BOOK],
  currentBookId: DEFAULT_BOOK_ID,
  currentBookName: DEFAULT_BOOK_NAME,
  booksLoading: false,
  isReady: true,
  refreshBooks: async () => [DEFAULT_BOOK],
  selectBook: async () => {},
  resetBooks: () => {},
};

const BookContext = createContext<BookContextType>(DEFAULT_CONTEXT);

export const BookProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [books, setBooks] = useState<Book[]>([DEFAULT_BOOK]);
  const [currentBookId, setCurrentBookId] = useState<number>(DEFAULT_BOOK_ID);
  const [booksLoading, setBooksLoading] = useState(false);
  const [isReady, setIsReady] = useState(false);

  // 读取当前账号持久化的选中账本，并拉取账本列表；选中项失效时回退默认账本
  const refreshBooks = useCallback(async () => {
    setBooksLoading(true);
    try {
      const account = await getActiveAccount();
      const list = await fetchBooks();
      const storedId = account ? await loadCurrentBookId(account) : DEFAULT_BOOK_ID;
      const validId = list.some(book => book.id === storedId) ? storedId : DEFAULT_BOOK_ID;
      if (account && validId !== storedId) {
        await saveCurrentBookId(account, validId);
      }
      setBooks(list);
      setCurrentBookId(validId);
      return list;
    } finally {
      setBooksLoading(false);
      setIsReady(true);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const account = await getActiveAccount();
      if (account) {
        const storedId = await loadCurrentBookId(account);
        if (mounted) setCurrentBookId(storedId);
      }
      if (mounted) setIsReady(true);
      // 后台同步账本列表；无网络时保留默认账本可用
      refreshBooks().catch(error => {
        console.warn('Failed to load books', error);
      });
    })();
    return () => {
      mounted = false;
    };
  }, [refreshBooks]);

  const selectBook = useCallback(async (bookId: number) => {
    const normalized = Number.isFinite(bookId) && bookId > 0 ? bookId : DEFAULT_BOOK_ID;
    setCurrentBookId(normalized);
    const account = await getActiveAccount();
    if (account) {
      await saveCurrentBookId(account, normalized);
    }
  }, []);

  const resetBooks = useCallback(() => {
    setBooks([DEFAULT_BOOK]);
    setCurrentBookId(DEFAULT_BOOK_ID);
    setBooksLoading(false);
    setIsReady(true);
  }, []);

  const currentBookName = useMemo(() => {
    const matched = books.find(book => book.id === currentBookId);
    if (matched) return matched.name;
    return currentBookId === DEFAULT_BOOK_ID ? DEFAULT_BOOK_NAME : `账本#${currentBookId}`;
  }, [books, currentBookId]);

  const value = useMemo(
    () => ({
      books,
      currentBookId,
      currentBookName,
      booksLoading,
      isReady,
      refreshBooks,
      selectBook,
      resetBooks,
    }),
    [books, currentBookId, currentBookName, booksLoading, isReady, refreshBooks, selectBook, resetBooks]
  );

  return <BookContext.Provider value={value}>{children}</BookContext.Provider>;
};

export const useBook = () => useContext(BookContext);

export default BookContext;
