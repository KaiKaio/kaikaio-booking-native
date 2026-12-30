import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { TextInput } from 'react-native';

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

import Notes from '../pages/Notes';
import { addNote, fetchNotes, updateNote } from '../services/note';
import { showToast } from '../utils/toast';
import { formatNoteTime } from '../utils/note';
import type { NoteItem } from '../types/note';

const mockFetchNotes = fetchNotes as jest.Mock;
const mockAddNote = addNote as jest.Mock;
const mockUpdateNote = updateNote as jest.Mock;
const mockShowToast = showToast as jest.Mock;

const SAMPLE_NOTES: NoteItem[] = [
  {
    id: 2,
    content: '较新的笔记内容',
    create_time: new Date(2026, 0, 2, 9, 5).getTime(),
    update_time: new Date(2026, 0, 2, 10, 30).getTime(),
  },
  {
    id: 1,
    content: '较早的笔记内容',
    create_time: new Date(2026, 0, 1, 8, 0).getTime(),
    update_time: new Date(2026, 0, 1, 8, 0).getTime(),
  },
];

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  });
}

async function renderPage() {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<Notes />);
  });
  await flush();
  return renderer;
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

describe('Notes 页面（issue #57）', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFetchNotes.mockResolvedValue(SAMPLE_NOTES);
    mockAddNote.mockResolvedValue(undefined);
    mockUpdateNote.mockResolvedValue(undefined);
  });

  it('挂载后加载并渲染笔记列表内容与格式化时间', async () => {
    const renderer = await renderPage();

    expect(mockFetchNotes).toHaveBeenCalledTimes(1);
    expect(hasText(renderer, '较新的笔记内容')).toBe(true);
    expect(hasText(renderer, '较早的笔记内容')).toBe(true);
    expect(hasText(renderer, `创建时间：${formatNoteTime(SAMPLE_NOTES[0].create_time)}`)).toBe(true);
    expect(hasText(renderer, `更新时间：${formatNoteTime(SAMPLE_NOTES[0].update_time)}`)).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('空列表时展示空态文案「还没有笔记」', async () => {
    mockFetchNotes.mockResolvedValueOnce([]);
    const renderer = await renderPage();

    expect(hasText(renderer, '还没有笔记')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('添加笔记：调用 addNote 后重新加载列表、清空输入并提示「已添加」', async () => {
    const created: NoteItem = {
      id: 3,
      content: '刚写的笔记',
      create_time: new Date(2026, 0, 3, 12, 0).getTime(),
      update_time: new Date(2026, 0, 3, 12, 0).getTime(),
    };
    mockFetchNotes
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([created]);

    const renderer = await renderPage();
    await pressByText(renderer, '写笔记');

    await act(async () => {
      getEditorInput(renderer).props.onChangeText('  刚写的笔记  ');
    });
    await pressByText(renderer, '提交');

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockAddNote).toHaveBeenCalledWith('刚写的笔记');
    expect(mockFetchNotes).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledWith('已添加');
    expect(hasText(renderer, '刚写的笔记')).toBe(true);

    await act(async () => {
      renderer.unmount();
    });
  });

  it('添加失败时提示错误文案并保留用户输入', async () => {
    mockFetchNotes.mockResolvedValueOnce([]);
    mockAddNote.mockRejectedValueOnce(new Error('系统错误'));

    const renderer = await renderPage();
    await pressByText(renderer, '写笔记');

    await act(async () => {
      getEditorInput(renderer).props.onChangeText('失败也不能丢的内容');
    });
    await pressByText(renderer, '提交');

    expect(mockAddNote).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledWith('系统错误');
    expect(mockShowToast).not.toHaveBeenCalledWith('已添加');
    expect(getEditorInput(renderer).props.value).toBe('失败也不能丢的内容');

    await act(async () => {
      renderer.unmount();
    });
  });

  it('编辑笔记：内容未变化时不请求直接关闭，修改后保存调用 updateNote 并提示「已保存」', async () => {
    mockFetchNotes.mockResolvedValue(SAMPLE_NOTES);
    const renderer = await renderPage();

    // 内容未变化：直接关闭面板，不调用 updateNote
    await pressByText(renderer, '较新的笔记内容');
    expect(getEditorInput(renderer).props.value).toBe('较新的笔记内容');
    await pressByText(renderer, '保存');
    expect(mockUpdateNote).not.toHaveBeenCalled();

    // 再次打开并修改内容后保存
    await pressByText(renderer, '较新的笔记内容');
    await act(async () => {
      getEditorInput(renderer).props.onChangeText('修改后的笔记');
    });
    mockFetchNotes.mockResolvedValueOnce([
      { ...SAMPLE_NOTES[0], content: '修改后的笔记' },
      SAMPLE_NOTES[1],
    ]);
    await pressByText(renderer, '保存');

    expect(mockUpdateNote).toHaveBeenCalledWith(SAMPLE_NOTES[0].id, '修改后的笔记');
    expect(mockFetchNotes).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledWith('已保存');

    await act(async () => {
      renderer.unmount();
    });
  });
});
