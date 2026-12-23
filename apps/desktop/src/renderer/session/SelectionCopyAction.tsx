import { useEffect, useState } from 'react';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import { MessageCheckIcon, MessageCopyIcon } from './SessionMessageIcons.js';

/** 回答和文件选区共用的复制按钮，点击时保留原选区。 */
export function SelectionCopyAction(props: { language: SessionUiLanguage; selectedText?: string }) {
  /** 复制成功后短暂显示对勾反馈。 */
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  /** 两种操作使用与会话一致的简短文案。 */
  const zh = props.language === 'zh-CN';
  if (!props.selectedText) return null;
  return (
    <Button
      unstyled
      type="button"
      aria-label={copied ? (zh ? '已复制选中文字' : 'Copied selected text') : zh ? '复制选中文字' : 'Copy selected text'}
      data-icon-tooltip={copied ? (zh ? '已复制' : 'Copied') : zh ? '复制' : 'Copy'}
      data-copied={copied || undefined}
      onPointerDown={(event) => event.preventDefault()}
      onClick={async () => setCopied(await copyText(props.selectedText ?? ''))}
    >
      {copied ? <MessageCheckIcon /> : <MessageCopyIcon />}
    </Button>
  );
}
