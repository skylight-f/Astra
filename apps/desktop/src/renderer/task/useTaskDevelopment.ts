import { useEffect, useRef, useState } from 'react';
import { formatVisibleApplicationError } from '../ui/ApplicationErrorDialog.js';
import { useAsyncAction } from '../ui/useAsyncAction.js';

/** 关闭详情后取消迟到的跳转。读取失败时保留原入口，允许用户原地重试。 */
export function useTaskDevelopment(language: 'zh-CN' | 'en-US', open: (signal: AbortSignal) => Promise<boolean>) {
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  useEffect(() => () => pending.current?.abort(), []);
  const action = useAsyncAction(async () => {
    const controller = new AbortController();
    pending.current = controller;
    setError('');
    try {
      await open(controller.signal);
    } catch (reason) {
      if (!controller.signal.aborted) setError(formatVisibleApplicationError(reason, language === 'zh-CN' ? 'zh-CN' : 'en'));
    } finally {
      pending.current = null;
    }
  });
  return { ...action, error };
}
