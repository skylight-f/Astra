import { SidebarSimpleIcon } from '@phosphor-icons/react/dist/csr/SidebarSimple';
import { LightbulbIcon } from '@phosphor-icons/react/dist/csr/Lightbulb';
import { useEffect, useState } from 'react';
import type { SessionUiLanguage } from './ThreadItemView.js';
import { Button } from '../ui/Button.js';
import { copyText } from '../ui/clipboard.js';
import { MessageCheckIcon, MessageCopyIcon } from './SessionMessageIcons.js';

/** 回答和文件选区共用复制、提问、解释按钮，并在点击时保留原选区。 */
export function SelectionQuestionActions(props: {
  /** 提示和无障碍名称沿用当前界面语言。 */
  language: SessionUiLanguage;
  /** 复制按钮读取的当前选区文字。 */
  selectedText?: string;
  /** 普通提问暂存引用，解释直接发送引用。 */
  onAsk?: (sendImmediately: boolean) => void;
}) {
  /** 复制成功后短暂显示对勾反馈。 */
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  /** 两种操作使用与会话一致的简短文案。 */
  const zh = props.language === 'zh-CN';
  return (
    <>
      {props.selectedText ? (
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
      ) : null}
      {props.onAsk ? (
        <>
          <Button unstyled type="button" aria-label={zh ? '在侧边栏提问' : 'Ask in sidebar'} data-icon-tooltip={zh ? '在侧边栏提问' : 'Ask in sidebar'} onPointerDown={(event) => event.preventDefault()} onClick={() => props.onAsk?.(false)}>
            <SidebarSimpleIcon aria-hidden="true" />
          </Button>
          <Button unstyled type="button" aria-label={zh ? '解释选中文字' : 'Explain selected text'} data-icon-tooltip={zh ? '解释' : 'Explain'} onPointerDown={(event) => event.preventDefault()} onClick={() => props.onAsk?.(true)}>
            <LightbulbIcon aria-hidden="true" />
          </Button>
        </>
      ) : null}
    </>
  );
}
