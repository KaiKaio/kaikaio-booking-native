import React from 'react';
import ConfirmDialog from './ConfirmDialog';
import { buildBillConflictMessage } from '../utils/billConflict';

export interface BillConflictDialogProps {
  visible: boolean;
  actionLabel: string; // 例如 '修改账单' / '删除账单' / '移动到账本'
  localSummary?: string;
  current: any;
  onUseServer: () => void; // cancel 按钮
  onOverride: () => void; // confirm 按钮
}

const BillConflictDialog = ({
  visible,
  actionLabel,
  localSummary,
  current,
  onUseServer,
  onOverride,
}: BillConflictDialogProps) => {
  return (
    <ConfirmDialog
      visible={visible}
      title="账单已被其他设备修改"
      message={buildBillConflictMessage({ actionLabel, localSummary, current })}
      cancelText="用服务端版本"
      confirmText="覆盖重试"
      onCancel={onUseServer}
      onConfirm={onOverride}
    />
  );
};

export default BillConflictDialog;
