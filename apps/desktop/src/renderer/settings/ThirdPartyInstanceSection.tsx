import { useId, useState, type ReactNode } from 'react';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { Button } from '../ui/Button.js';
import { ConfirmPopconfirm } from '../ui/ConfirmPopconfirm.js';
import type { SettingsSaveState } from './useSettingsAutosave.js';

type InstanceDraft = { id: string | null };
type InstanceStatus = 'loading' | 'idle' | 'saving' | 'deleting' | 'checking' | 'revealing' | 'clearing';

/** 只在用户打开表单时保留草稿。切换、收起和保存后同时清除已显示的凭据。 */
export function useInstanceEditor<Draft extends InstanceDraft>(emptyDraft: () => Draft, hideCredentials: () => void) {
  const [draft, setDraft] = useState(emptyDraft);
  const [original, setOriginal] = useState<Draft | null>(null);
  const [status, setStatus] = useState<InstanceStatus>('loading');
  const [saveState, setSaveState] = useState<SettingsSaveState>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [checkedId, setCheckedId] = useState<string | null>(null);

  function resetFeedback() {
    setSaveState('idle');
    setMessage(null);
    setCheckedId(null);
  }

  function edit(next: Draft | null) {
    hideCredentials();
    setOriginal(next);
    setDraft(next ?? emptyDraft());
    resetFeedback();
  }

  return {
    draft,
    setDraft,
    status,
    setStatus,
    busy: status !== 'idle',
    checkedId,
    setCheckedId,
    saveState,
    setSaveState,
    message,
    setMessage,
    resetFeedback,
    edit,
    open: original !== null,
    creating: original?.id === null,
    draftDirty: original !== null && JSON.stringify(draft) !== JSON.stringify(original),
    startNew: () => edit(emptyDraft()),
    close: () => edit(null),
  };
}

interface InstanceRow {
  id: string;
  name: string;
  detail: string;
  status: string;
  configured: boolean;
  onEdit: () => void;
  onCheck?: () => Promise<void>;
}

interface InstanceSectionProps<Draft extends InstanceDraft> {
  zh: boolean;
  title: string;
  newLabel?: string;
  description?: string;
  emptyText: string;
  rows: InstanceRow[];
  checkLabel: string;
  checkConfirmation?: { title: string; description: string; okText: string };
  editor: ReturnType<typeof useInstanceEditor<Draft>>;
  canSave: boolean;
  onSave: () => Promise<void>;
  manageActions: ReactNode;
  children: ReactNode;
}

/** 摘要行始终展示公开信息，只有当前实例在行内展开编辑器。 */
export function ThirdPartyInstanceSection<Draft extends InstanceDraft>(props: InstanceSectionProps<Draft>) {
  const { zh, title, editor, rows, checkConfirmation } = props;
  const { busy, creating, draftDirty, saveState, message, checkedId } = editor;
  const editorId = useId();
  const cancel = zh ? '取消' : 'Cancel';
  const saveLabel = creating ? (zh ? '创建实例' : 'Create instance') : zh ? '保存修改' : 'Save changes';
  const retryLabel = creating ? (zh ? '重试创建' : 'Retry create') : zh ? '重试保存' : 'Retry save';
  const collapseLabel = draftDirty ? (zh ? '取消编辑' : cancel) : zh ? '收起' : 'Collapse';
  const feedback = message ? (
    <p className="model-connection-message" role="status">
      {message}
    </p>
  ) : null;
  const form = editor.open ? (
    <fieldset
      id={editorId}
      className="model-connection-editor"
      aria-label={zh ? `${title}编辑器` : `Edit ${title}`}
      disabled={busy}
      onInput={editor.resetFeedback}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)) return;
        event.preventDefault();
        void props.onSave();
      }}
    >
      {props.children}
      <footer className="third-party-instance-footer">
        {!creating ? <div className="third-party-instance-actions">{props.manageActions}</div> : null}
        <div className="third-party-instance-actions">
          {draftDirty ? (
            <span className="third-party-save-hint" role="status">
              {zh ? '有未保存修改' : 'Unsaved changes'}
            </span>
          ) : null}
          <Button variant="primary" size="compact" onClick={props.onSave} disabled={busy || !props.canSave || (!creating && !draftDirty)}>
            {saveState === 'failed' ? retryLabel : saveLabel}
          </Button>
        </div>
      </footer>
      {feedback}
    </fieldset>
  ) : null;

  return (
    <section className="third-party-instance-section" aria-label={title}>
      <header className="settings-section-heading model-connections-heading">
        <span>
          <strong>{title}</strong>
        </span>
        <Button size="compact" aria-expanded={creating} aria-controls={creating ? editorId : undefined} disabled={busy || (!creating && draftDirty)} onClick={creating ? editor.close : editor.startNew}>
          {!creating ? <PlusIcon aria-hidden="true" /> : null}
          {creating ? (zh ? '取消新建' : cancel) : (props.newLabel ?? (zh ? '新建实例' : 'New instance'))}
        </Button>
      </header>
      {props.description ? <p className="third-party-instance-help">{props.description}</p> : null}
      {creating ? form : null}
      {!rows.length && !creating && !message ? <p className="third-party-instance-help">{editor.status === 'loading' ? (zh ? '正在读取实例…' : 'Loading instances…') : props.emptyText}</p> : null}
      {rows.length ? (
        <ul className="third-party-instance-list">
          {rows.map(({ id, name, detail, configured, status, onEdit, onCheck }, index) => {
            const identityId = `${editorId}-identity-${index}`;
            const expanded = editor.draft.id === id;
            const checkDisabled = busy || draftDirty || (editor.open && !expanded);
            const check = async () => {
              editor.setCheckedId(id);
              await onCheck?.();
            };
            const checkButton = onCheck ? (
              <Button size="compact" aria-describedby={identityId} disabled={checkDisabled} busy={editor.status === 'checking' && checkedId === id} onClick={checkConfirmation ? undefined : check}>
                {props.checkLabel}
              </Button>
            ) : null;
            return (
              <li key={id}>
                <div className="third-party-instance-row">
                  <div id={identityId} className="third-party-instance-identity">
                    <div>
                      <strong>{name}</strong>
                      <span className="third-party-instance-status" data-configured={configured}>
                        {status}
                      </span>
                    </div>
                    <small>{detail}</small>
                  </div>
                  <div className="third-party-instance-actions">
                    {checkButton && checkConfirmation ? (
                      <ConfirmPopconfirm {...checkConfirmation} cancelText={cancel} disabled={checkDisabled} onConfirm={check}>
                        {checkButton}
                      </ConfirmPopconfirm>
                    ) : (
                      checkButton
                    )}
                    <Button size="compact" aria-describedby={identityId} aria-expanded={expanded} aria-controls={expanded ? editorId : undefined} disabled={busy || (!expanded && draftDirty)} onClick={expanded ? editor.close : onEdit}>
                      {expanded ? collapseLabel : zh ? '编辑' : 'Edit'}
                    </Button>
                  </div>
                </div>
                {expanded ? form : !editor.open && checkedId === id ? feedback : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {!editor.open && !rows.some((row) => row.id === checkedId) ? feedback : null}
    </section>
  );
}
