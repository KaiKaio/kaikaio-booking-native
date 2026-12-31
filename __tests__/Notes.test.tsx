import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { TextInput } from 'react-native';

const realSetImmediate = setImmediate;

// RN jest preset 的 Modal mock 在测试树中可能不透传 children，透传 children 以便操作 ConfirmDialog
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const R = jest.requireActual('react');
  const Modal = (props: any) =>
    props.visible === false ? null : R.createElement('View', null, props.children);
  return { __esModule: true, default: Modal };
});

jest.mock('react-native-vector-icons/MaterialIcons', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return (props: any) => R.createElement(View, props);
});

jest.mock('../utils/toast', () => ({
  showToast: jest.fn(),
}));

jest.mock('../services/note', () => ({
  fetchNotes: jest.fn(),
  addNote: jest.fn(),
  deleteNote: jest.fn(),
  updateNote: jest.fn(),
}));

jest.mock('../components/NoteConflictDialog', () => {
  const R = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  const NoteConflictDialog = (props: any) =>
    R.createElement(View, {
      testID: 'note-conflict-dialog',
      visible: props.visible,
      actionLabel: props.actionLabel,
      localContent: props.localContent,
      current: props.current,
      onUseServer: props.onUseServer,
      onOverride: props.onOverride,
    });
  return { __esModule: true, default: NoteConflictDialog };
});

import Notes from '../pages/Notes';
import { addNote, deleteNote, fetchNotes, updateNote } from '../services/note';
import { showToast } from '../utils/toast';
import { formatNoteTime } from '../utils/note';
import { getNotesCacheKey, getNotesOpsKey } from '../utils/storage';
import { ApiBusinessError } from '../request';
import type { NoteItem } from '../types/note';
import type { NoteOfflineOp } from '../utils/noteOffline';

const mockFetchNotes = fetchNotes as jest.Mock;
const mockAddNote = addNote as jest.Mock;
const mockUpdateNote = updateNote as jest.Mock;
const mockDeleteNote = deleteNote as jest.Mock;
const mockShowToast = showToast as jest.Mock;

const ACCOUNT = 'acc_notes_page_test';

const SAMPLE_NOTES: NoteItem[] = [
  {
    id: 2,
    content: '较新的笔记内容',
    create_time: new Date(2026, 0, 2, 9, 5).getTime(),
    update_time: new Date(2026, 0, 2, 10, 30).getTime(),
    version: 4,
  },
  {
    id: 1,
    content: '较早的笔记内容',
    create_time: new Date(2026, 0, 1, 8, 0).getTime(),
    update_time: new Date(2026, 0, 1, 8, 0).getTime(),
    version: 1,
  },
];

async function flush() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise(resolve => realSetImmediate(resolve));
    });
  }
}

async function renderPage() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Notes />);
  });
  await flush();
  return renderer;
}

async function unmountPage(renderer: TestRenderer.ReactTestRenderer) {
  await act(async () => {
    renderer.unmount();
  });
  await flush();
}

function childrenText(children: any): string {
  if (typeof children === 'string' || typeof children === 'number') {
    return String(children);
  }
  if (Array.isArray(children)) {
    return children.map(childrenText).join('');
  }
  return '';
}

function collectExactPressables(renderer: TestRenderer.ReactTestRenderer, label: string) {
  const textNodes = renderer.root.findAll(
    (n: any) => n.props && childrenText(n.props.children).trim() === label
  );
  const pressables: any[] = [];
  for (const textNode of textNodes) {
    let node: any = textNode;
    while (node) {
      if (typeof node.props?.onPress === 'function') {
        if (!pressables.includes(node)) pressables.push(node);
        break;
      }
      node = node.parent;
    }
  }
  return pressables;
}

async function pressByText(
  renderer: TestRenderer.ReactTestRenderer,
  label: string
) {
  const pressables = collectExactPressables(renderer, label);
  if (pressables.length === 0) {
    throw new Error(`No pressable found for exact text: ${label}`);
  }
  await act(async () => {
    await pressables[0].props.onPress();
  });
  await flush();
}

function hasText(renderer: TestRenderer.ReactTestRenderer, text: string): boolean {
  return (
    renderer.root.findAll(
      (n: any) => n.props && childrenText(n.props.children).includes(text)
    ).length > 0
  );
}

function getEditorInput(renderer: TestRenderer.ReactTestRenderer) {
  const inputs = renderer.root.findAllByType(TextInput);
  if (inputs.length === 0) {
    throw new Error('Editor TextInput not found');
  }
  return inputs[0];
}

async function pressDeleteFor(renderer: TestRenderer.ReactTestRenderer, key: string | number) {
  const label = `删除笔记-${key}`;
  const buttons = renderer.root.findAll(
    (n: any) => n.props?.accessibilityLabel === label && typeof n.props?.onPress === 'function'
  );
  if (buttons.length === 0) {
    throw new Error(`Delete button not found: ${label}`);
  }
  await act(async () => {
    buttons[0].props.onPress();
  });
  await flush();
  await pressByText(renderer, '删除');
  await flush();
}

function getConflictDialogs(renderer: TestRenderer.ReactTestRenderer) {
  // mock 组件与其渲染的 View 都带 testID，只保留宿主节点避免重复计数
  return renderer.root.findAll(
    (n: any) => n.props?.testID === 'note-conflict-dialog' && typeof n.type === 'string'
  );
}

async function readOps(): Promise<NoteOfflineOp[]> {
  const raw = await AsyncStorage.getItem(getNotesOpsKey(ACCOUNT));
  return raw ? JSON.parse(raw) : [];
}

async function readCache(): Promise<NoteItem[]> {
  const raw = await AsyncStorage.getItem(getNotesCacheKey(ACCOUNT));
  return raw ? JSON.parse(raw) : [];
}

describe('Notes 页面（离线缓存 + 离线队列 + 冲突，issue #67）', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await AsyncStorage.clear();
    await AsyncStorage.setItem('active_account', ACCOUNT);

    mockFetchNotes.mockResolvedValue(SAMPLE_NOTES);
    mockAddNote.mockResolvedValue({
      id: 3,
      version: 0,
      create_time: new Date(2026, 0, 3, 12, 0).getTime(),
      update_time: new Date(2026, 0, 3, 12, 0).getTime(),
    });
    mockUpdateNote.mockImplementation(async (id: number) => ({
      id,
      version: 5,
      update_time: new Date(2026, 0, 3, 12, 30).getTime(),
    }));
    mockDeleteNote.mockResolvedValue({});
  });

  it('1. 挂载后加载并渲染笔记列表与时间，成功缓存落盘', async () => {
    const renderer = await renderPage();

    expect(mockFetchNotes).toHaveBeenCalledTimes(1);
    expect(hasText(renderer, '较新的笔记内容')).toBe(true);
    expect(hasText(renderer, '较早的笔记内容')).toBe(true);
    expect(hasText(renderer, `创建时间：${formatNoteTime(SAMPLE_NOTES[0].create_time)}`)).toBe(true);
    expect(hasText(renderer, `更新时间：${formatNoteTime(SAMPLE_NOTES[0].update_time)}`)).toBe(true);

    const cached = await readCache();
    expect(cached.map(item => item.id)).toEqual([2, 1]);
    expect(await AsyncStorage.getItem(`notes_cache_user:${ACCOUNT}`)).not.toBeNull();

    await unmountPage(renderer);
  });

  it('2. 空列表时展示空态文案「还没有笔记」', async () => {
    mockFetchNotes.mockResolvedValue([]);
    const renderer = await renderPage();

    expect(hasText(renderer, '还没有笔记')).toBe(true);

    await unmountPage(renderer);
  });

  it('3. 添加笔记：入队并立即同步成功，调用 addNote、提示「已添加」、编辑器关闭且队列清空', async () => {
    mockFetchNotes.mockResolvedValue([]);
    const renderer = await renderPage();

    await pressByText(renderer, '写笔记');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('  刚写的笔记  ');
    });
    await pressByText(renderer, '提交');
    await flush();

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockAddNote).toHaveBeenCalledWith('刚写的笔记');
    expect(mockShowToast).toHaveBeenCalledWith('已添加');
    expect(renderer.root.findAllByType(TextInput)).toHaveLength(0);
    expect(hasText(renderer, '刚写的笔记')).toBe(true);
    expect(await readOps()).toHaveLength(0);

    await unmountPage(renderer);
  });

  it('4. 添加成功但服务端返回无 data：不崩溃并提示、队列最终清空', async () => {
    mockFetchNotes.mockResolvedValue([]);
    mockAddNote.mockResolvedValueOnce(undefined);
    const renderer = await renderPage();

    await pressByText(renderer, '写笔记');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('无返回数据的新笔记');
    });
    await pressByText(renderer, '提交');
    await flush();

    expect(mockAddNote).toHaveBeenCalledWith('无返回数据的新笔记');
    expect(mockShowToast).toHaveBeenCalledWith('已添加');
    expect(await readOps()).toHaveLength(0);

    await unmountPage(renderer);
  });

  it('5. 离线添加：提示已存本地、列表带角标，重启（离线）后仍可见并展示离线横幅', async () => {
    mockAddNote.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderPage();

    await pressByText(renderer, '写笔记');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('断网也要保住的新笔记');
    });
    await pressByText(renderer, '提交');
    await flush();

    expect(mockAddNote).toHaveBeenCalledWith('断网也要保住的新笔记');
    expect(mockShowToast).toHaveBeenCalledWith('已保存到本地，稍后自动同步');
    expect(hasText(renderer, '断网也要保住的新笔记')).toBe(true);
    expect(hasText(renderer, '同步失败') || hasText(renderer, '待同步')).toBe(true);
    expect(renderer.root.findAllByType(TextInput)).toHaveLength(0);

    const ops = await readOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op).toBe('add');
    expect(ops[0].content).toBe('断网也要保住的新笔记');

    await unmountPage(renderer);
    mockFetchNotes.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const offlineRenderer = await renderPage();

    expect(hasText(offlineRenderer, '断网也要保住的新笔记')).toBe(true);
    expect(hasText(offlineRenderer, '当前离线，展示缓存笔记')).toBe(true);

    await unmountPage(offlineRenderer);
  });

  it('6. 编辑笔记：未改动直接关闭不调 updateNote；修改后带版本保存并提示「已保存」', async () => {
    const renderer = await renderPage();

    await pressByText(renderer, '较新的笔记内容');
    expect(getEditorInput(renderer).props.value).toBe('较新的笔记内容');
    await pressByText(renderer, '保存');
    expect(mockUpdateNote).not.toHaveBeenCalled();

    await pressByText(renderer, '较新的笔记内容');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('修改后的笔记');
    });
    await pressByText(renderer, '保存');
    await flush();

    expect(mockUpdateNote).toHaveBeenCalledTimes(1);
    expect(mockUpdateNote).toHaveBeenCalledWith(
      SAMPLE_NOTES[0].id,
      '修改后的笔记',
      SAMPLE_NOTES[0].version
    );
    expect(mockShowToast).toHaveBeenCalledWith('已保存');
    expect(hasText(renderer, '修改后的笔记')).toBe(true);
    expect(await readOps()).toHaveLength(0);

    await unmountPage(renderer);
  });

  it('7a. 编辑 409 冲突：弹对话框并标「冲突待处理」，选用服务端版本后恢复服务端内容', async () => {
    const current = { ...SAMPLE_NOTES[0], content: '其他设备内容', version: 9 };
    mockUpdateNote.mockRejectedValue(
      new ApiBusinessError(409, '笔记已被其他设备修改，请刷新后重试', { current })
    );
    const renderer = await renderPage();

    await pressByText(renderer, '较新的笔记内容');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('本机修改内容');
    });
    await pressByText(renderer, '保存');
    await flush();

    let dialogs = getConflictDialogs(renderer);
    expect(dialogs).toHaveLength(1);
    expect(dialogs[0].props.actionLabel).toBe('修改笔记');
    expect(dialogs[0].props.localContent).toBe('本机修改内容');
    expect(dialogs[0].props.current?.content).toBe('其他设备内容');
    expect(dialogs[0].props.current?.version).toBe(9);
    expect(hasText(renderer, '冲突待处理')).toBe(true);

    // 网络刷新也返回服务端最新内容
    mockFetchNotes.mockResolvedValue([current, SAMPLE_NOTES[1]]);
    await act(async () => {
      await dialogs[0].props.onUseServer();
    });
    await flush();

    dialogs = getConflictDialogs(renderer);
    expect(dialogs).toHaveLength(0);
    expect(await readOps()).toHaveLength(0);
    expect(hasText(renderer, '其他设备内容')).toBe(true);
    expect(hasText(renderer, '冲突待处理')).toBe(false);

    await unmountPage(renderer);
  });

  it('7b. 编辑 409 冲突：点覆盖重试后按服务端最新 baseVersion 重新提交并移除 op', async () => {
    const current = { ...SAMPLE_NOTES[0], content: '其他设备内容', version: 9 };
    mockUpdateNote
      .mockRejectedValueOnce(
        new ApiBusinessError(409, '笔记已被其他设备修改，请刷新后重试', { current })
      )
      .mockResolvedValueOnce({ id: SAMPLE_NOTES[0].id, version: 10, update_time: Date.now() });
    const renderer = await renderPage();

    await pressByText(renderer, '较新的笔记内容');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('坚持本机覆盖');
    });
    await pressByText(renderer, '保存');
    await flush();

    const dialogs = getConflictDialogs(renderer);
    expect(dialogs).toHaveLength(1);

    await act(async () => {
      await dialogs[0].props.onOverride();
    });
    await flush();

    expect(mockUpdateNote).toHaveBeenCalledTimes(2);
    expect(mockUpdateNote).toHaveBeenNthCalledWith(2, SAMPLE_NOTES[0].id, '坚持本机覆盖', 9);
    expect(getConflictDialogs(renderer)).toHaveLength(0);
    expect(await readOps()).toHaveLength(0);
    expect(hasText(renderer, '坚持本机覆盖')).toBe(true);

    await unmountPage(renderer);
  });

  it('8. 删除笔记：deleteNote 成功后提示「已删除」并从列表和缓存移除', async () => {
    const renderer = await renderPage();
    expect(hasText(renderer, '较新的笔记内容')).toBe(true);

    await pressDeleteFor(renderer, SAMPLE_NOTES[0].id);

    expect(mockDeleteNote).toHaveBeenCalledTimes(1);
    expect(mockDeleteNote).toHaveBeenCalledWith(SAMPLE_NOTES[0].id, SAMPLE_NOTES[0].version);
    expect(mockShowToast).toHaveBeenCalledWith('已删除');
    expect(hasText(renderer, '较新的笔记内容')).toBe(false);
    expect((await readCache()).some(item => item.id === SAMPLE_NOTES[0].id)).toBe(false);
    expect(await readOps()).toHaveLength(0);

    await unmountPage(renderer);
  });

  it('9. 离线删除：提示「已删除，稍后自动同步」并乐观移除；重启后队列仍拦截缓存项不显示', async () => {
    mockDeleteNote.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderPage();

    await pressDeleteFor(renderer, SAMPLE_NOTES[0].id);

    expect(mockShowToast).toHaveBeenCalledWith('已删除，稍后自动同步');
    expect(hasText(renderer, '较新的笔记内容')).toBe(false);
    const ops = await readOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].op).toBe('delete');

    // 缓存中仍存在该笔记（未被物理清除），靠队列 delete op 隐藏
    await unmountPage(renderer);
    mockFetchNotes.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const offlineRenderer = await renderPage();

    expect((await readCache()).some(item => item.id === SAMPLE_NOTES[0].id)).toBe(true);
    expect(hasText(offlineRenderer, '较新的笔记内容')).toBe(false);
    expect(hasText(offlineRenderer, '当前离线，展示缓存笔记')).toBe(true);

    await unmountPage(offlineRenderer);
  });

  it('10. 离线读缓存：预置缓存且 fetchNotes 失败时展示缓存与离线横幅，不进入错误态', async () => {
    const cached: NoteItem[] = [
      makeCachedNote(101, '离线缓存甲'),
      makeCachedNote(102, '离线缓存乙'),
    ];
    await AsyncStorage.setItem(getNotesCacheKey(ACCOUNT), JSON.stringify(cached));
    mockFetchNotes.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));

    const renderer = await renderPage();

    expect(hasText(renderer, '离线缓存甲')).toBe(true);
    expect(hasText(renderer, '离线缓存乙')).toBe(true);
    expect(hasText(renderer, '当前离线，展示缓存笔记')).toBe(true);
    expect(hasText(renderer, '获取笔记列表失败')).toBe(false);
    expect(collectExactPressables(renderer, '重试')).toHaveLength(0);

    await unmountPage(renderer);
  });

  it('11. 离线编辑队列：updateNote 网络失败时立即展示本地修改与角标，重启后仍保留', async () => {
    mockUpdateNote.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderPage();

    await pressByText(renderer, '较新的笔记内容');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('离线期间改的内容');
    });
    await pressByText(renderer, '保存');
    await flush();

    expect(hasText(renderer, '离线期间改的内容')).toBe(true);
    expect(hasText(renderer, '待同步') || hasText(renderer, '同步失败')).toBe(true);

    await unmountPage(renderer);
    mockFetchNotes.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const offlineRenderer = await renderPage();

    expect(hasText(offlineRenderer, '离线期间改的内容')).toBe(true);

    await unmountPage(offlineRenderer);
  });

  it('12. 删除本地未同步新增：直接移除本地 add op，不产生 delete op', async () => {
    mockAddNote.mockRejectedValue(new Error('NETWORK_UNAVAILABLE'));
    const renderer = await renderPage();

    await pressByText(renderer, '写笔记');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('本地临时未同步笔记');
    });
    await pressByText(renderer, '提交');
    await flush();

    expect(hasText(renderer, '本地临时未同步笔记')).toBe(true);
    const opsBefore = await readOps();
    expect(opsBefore).toHaveLength(1);
    const localId = opsBefore[0].entityId;
    expect(localId).toEqual(expect.stringContaining('note_local_'));

    await pressDeleteFor(renderer, localId);

    expect(mockDeleteNote).not.toHaveBeenCalled();
    expect(await readOps()).toHaveLength(0);
    expect(hasText(renderer, '本地临时未同步笔记')).toBe(false);

    await unmountPage(renderer);
  });
});

function makeCachedNote(id: number, content: string): NoteItem {
  return {
    id,
    content,
    create_time: new Date(2026, 0, 5, 8, id).getTime(),
    update_time: new Date(2026, 0, 5, 9, id).getTime(),
    version: 0,
  };
}
