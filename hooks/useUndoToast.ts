import { useRef, useState } from 'react';

export const useUndoToast = () => {
  // ===== 记账成功轻量 Toast + 撤销 =====
  const [undoToast, setUndoToast] = useState<{
    message: string;
    onUndo: () => void;
    secondary?: { label: string; onPress: () => void };
  } | null>(null);
  const undoToastTimerRef = useRef<NodeJS.Timeout | null>(null);

  const showUndoToast = (
    message: string,
    onUndo: () => void,
    secondary?: { label: string; onPress: () => void }
  ) => {
    if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
    setUndoToast({ message, onUndo, secondary });
    undoToastTimerRef.current = setTimeout(() => setUndoToast(null), 4000);
  };

  const dismiss = (callback?: () => void) => {
    if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
    setUndoToast(null);
    callback?.();
  };

  return { undoToast, showUndoToast, dismiss };
};
