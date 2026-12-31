import React from 'react';
import ConfirmDialog from './ConfirmDialog';
import { buildNoteConflictMessage } from '../utils/note';

export interface NoteConflictDialogProps {
  visible: boolean;
  actionLabel: string; // '修改笔记' / '删除笔记'
  localContent?: string;
  current: any;
  onUseServer: () => void; // cancel 按钮
  onOverride: () => void; // confirm 按钮
}

const NoteConflictDialog = ({
  visible,
  actionLabel,
  localContent,
  current,
  onUseServer,
  onOverride,
}: NoteConflictDialogProps) => {
  return (
    <ConfirmDialog
      visible={visible}
      title="笔记已被其他设备修改"
      message={buildNoteConflictMessage({ actionLabel, localContent, current })}
      cancelText="用服务端版本"
      confirmText="覆盖重试"
      onCancel={onUseServer}
      onConfirm={onOverride}
    />
  );
};

export default NoteConflictDialog;
