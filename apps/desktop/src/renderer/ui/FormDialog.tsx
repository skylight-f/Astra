import { useId, type FormEvent, type ReactNode } from 'react';
import { XIcon as X } from '@phosphor-icons/react/dist/csr/X';
import { Button, type ButtonVariant } from './Button.js';
import { ModalPortal } from './ModalPortal.js';
import { Form } from './Form.js';

/** 表单操作共用标题、滚动表单和操作区，焦点与关闭行为交给全局弹窗。 */
export function FormDialog(props: {
  title: string;
  /** 随标题常驻的补充说明，独立于弹窗的可访问名称。 */
  titleHint?: ReactNode;
  /** 业务只扩展内容布局，不重写按钮与弹窗行为。 */
  className?: string;
  description?: string;
  zh: boolean;
  busy: boolean;
  submitLabel: string;
  footerHint?: ReactNode;
  /** 次要业务操作与反馈固定在底部，不要求滚动长表单。 */
  footerLeading?: ReactNode;
  footerStatus?: ReactNode;
  /** 只读测试等其他等待态不将提交按钮误标为正在保存。 */
  submitBusy?: boolean;
  /** 保存等操作在表单原位等待提交回执时可提供具体文案。 */
  submitBusyLabel?: string;
  /** 保留标准弹窗尺寸时，用按钮颜色区分高危确认。 */
  submitVariant?: ButtonVariant;
  submitDisabled?: boolean;
  danger?: boolean;
  children?: ReactNode;
  onClose(): void;
  onSubmit(event: FormEvent<HTMLFormElement>): void | Promise<void>;
}) {
  /** 同页多层弹窗保持独立的可访问名称。 */
  const id = useId();
  const title = <h2 id={`${id}-title`}>{props.title}</h2>;
  const describedBy = [props.titleHint && `${id}-title-hint`, props.description && `${id}-description`].filter(Boolean).join(' ');
  return (
    <ModalPortal dismissDisabled={props.busy} onDismiss={props.onClose} role={props.danger ? 'alertdialog' : 'dialog'} aria-labelledby={`${id}-title`} aria-describedby={describedBy || undefined}>
      <Form className={['astra-form-dialog astra-solid-form-surface', props.className].filter(Boolean).join(' ')} onSubmit={props.onSubmit} data-modal-surface={props.danger ? 'alertdialog' : 'dialog'}>
        <header>
          {props.titleHint ? (
            <div className="astra-form-title-with-hint">
              {title}
              <span id={`${id}-title-hint`}>{props.titleHint}</span>
            </div>
          ) : (
            title
          )}
          <Button className="astra-form-dialog-close" aria-label={props.zh ? '关闭' : 'Close'} onClick={props.onClose} disabled={props.busy}>
            <X aria-hidden="true" />
          </Button>
        </header>
        <fieldset className="astra-form-fields" disabled={props.busy}>
          {props.description ? (
            <p id={`${id}-description`} className="astra-form-description">
              {props.description}
            </p>
          ) : null}
          {props.children}
        </fieldset>
        <footer>
          {props.footerStatus ? <div className="astra-form-footer-status">{props.footerStatus}</div> : null}
          {props.footerLeading ? <div className="astra-form-footer-leading">{props.footerLeading}</div> : null}
          {props.footerHint ? <small className="astra-form-footer-hint">{props.footerHint}</small> : null}
          <Button onClick={props.onClose} disabled={props.busy}>
            {props.zh ? '取消' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            variant={props.submitVariant ?? (props.danger ? 'danger' : 'primary')}
            busy={props.submitBusy ?? props.busy}
            busyLabel={props.submitBusyLabel ?? (props.zh ? '处理中…' : 'Working…')}
            disabled={props.submitDisabled}
          >
            {props.submitLabel}
          </Button>
        </footer>
      </Form>
    </ModalPortal>
  );
}
