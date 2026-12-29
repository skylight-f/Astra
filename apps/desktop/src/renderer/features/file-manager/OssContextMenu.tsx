import { createPortal } from 'react-dom';
import { ossBatchEntryLimit, type FileManagerEntry, type FileManagerSource } from '@astra/shared';
import { canTransferOss, canDeleteOss, canEditOssHeaders } from './fileBrowse.js';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowClockwise';
import { ClipboardTextIcon } from '@phosphor-icons/react/dist/csr/ClipboardText';
import { ClockCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ClockCounterClockwise';
import { CopyIcon } from '@phosphor-icons/react/dist/csr/Copy';
import { DownloadSimpleIcon } from '@phosphor-icons/react/dist/csr/DownloadSimple';
import { EyeIcon } from '@phosphor-icons/react/dist/csr/Eye';
import { FileTextIcon } from '@phosphor-icons/react/dist/csr/FileText';
import { FolderOpenIcon } from '@phosphor-icons/react/dist/csr/FolderOpen';
import { FolderPlusIcon } from '@phosphor-icons/react/dist/csr/FolderPlus';
import { GearSixIcon } from '@phosphor-icons/react/dist/csr/GearSix';
import { KeyIcon } from '@phosphor-icons/react/dist/csr/Key';
import { LinkSimpleIcon } from '@phosphor-icons/react/dist/csr/LinkSimple';
import { PencilSimpleIcon } from '@phosphor-icons/react/dist/csr/PencilSimple';
import { ScissorsIcon } from '@phosphor-icons/react/dist/csr/Scissors';
import { TrashIcon } from '@phosphor-icons/react/dist/csr/Trash';
import { UploadSimpleIcon } from '@phosphor-icons/react/dist/csr/UploadSimple';
import { SnowflakeIcon } from '@phosphor-icons/react/dist/csr/Snowflake';
import { FolderSimpleIcon } from '@phosphor-icons/react/dist/csr/FolderSimple';
import { FilesIcon } from '@phosphor-icons/react/dist/csr/Files';
import { MenuSurface } from '../../ui/MenuSurface.js';
import { Button } from '../../ui/Button.js';
import { archiveClass } from './OssTextRestoreDialogs.js';

export type OssMenuState = { x: number; y: number; anchor?: HTMLElement; entries: FileManagerEntry[] };
export type OssMenuAction =
  | 'open'
  | 'upload'
  | 'upload-folder'
  | 'new-folder'
  | 'new-bucket'
  | 'refresh'
  | 'download'
  | 'copy'
  | 'cut'
  | 'paste'
  | 'copy-to'
  | 'move-to'
  | 'rename'
  | 'delete'
  | 'grant'
  | 'versions'
  | 'share'
  | 'headers'
  | 'acl'
  | 'symlink'
  | 'manage'
  | 'edit'
  | 'office'
  | 'restore'
  | 'copy-path';
type Props = {
  menu: OssMenuState;
  zh: boolean;
  source: FileManagerSource;
  bucketList: boolean;
  writable: boolean;
  canPaste: boolean;
  onClose: () => void;
  onAction: (action: OssMenuAction, entries: FileManagerEntry[]) => void;
};
const officePreviewExtension = /\.(?:doc|dot|wps|wpt|docx|dotx|docm|dotm|rtf|ppt|pptx|pptm|ppsx|ppsm|pps|potx|potm|dpt|dps|xls|xlt|et|xlsx|xltx|csv|xlsm|xltm|pdf)$/iu;

/** 列表、平铺和更多按钮共用同一选择和操作范围。 */
export function OssContextMenu({ menu, zh, source, bucketList, writable, canPaste, onAction, onClose }: Props) {
  const { entries } = menu;
  const t = (a: string, b: string) => (zh ? a : b);
  const mod = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const item = entries.length === 1 ? entries[0] : undefined;
  const object = item?.kind === 'file' && item.identity;
  const folder = item?.kind === 'directory';
  const transfer = canTransferOss(entries);
  const action = (id: OssMenuAction, Icon: typeof CopyIcon, label: string, key?: string, disabled = false, title?: string) => (
    <Button
      unstyled
      role="menuitem"
      data-danger={id === 'delete' || undefined}
      disabled={disabled}
      title={title}
      onClick={() => {
        onClose();
        onAction(id, entries);
      }}
    >
      <Icon size={15} aria-hidden="true" />
      <span>{label}</span>
      {key && <kbd>{key}</kbd>}
    </Button>
  );
  return createPortal(
    <MenuSurface
      className="astra-context-menu oss-file-menu"
      toggleAnchor={menu.anchor}
      aria-label={t('OSS 操作', 'OSS actions')}
      style={{ position: 'fixed', left: menu.x, top: menu.y }}
      onClose={onClose}
      onContextMenu={(event) => event.preventDefault()}
    >
      {!entries.length ? (
        <>
          {bucketList && !source.bucket && !source.prefix && action('new-bucket', FolderPlusIcon, t('创建 Bucket', 'Create bucket'))}
          {writable && (
            <>
              {action('upload', UploadSimpleIcon, t('上传文件', 'Upload files'))}
              {action('upload-folder', FolderSimpleIcon, t('上传目录', 'Upload folder'))}
              {action('new-folder', FolderPlusIcon, t('新建目录', 'New folder'))}
              {action('paste', ClipboardTextIcon, t('粘贴', 'Paste'), mod + 'V', !canPaste)}
              <hr />
            </>
          )}
          {action('refresh', ArrowClockwiseIcon, t('刷新', 'Refresh'))}
        </>
      ) : (
        <>
          {entries.length > 1 && (
            <div className="oss-menu-summary">
              {entries.length} {t('项已选', 'items selected')}
            </div>
          )}
          {!item && !transfer && !canDeleteOss(entries) && (
            <>
              <div className="oss-menu-summary">{t('请缩小选区或移除不支持的类型', 'Reduce the selection or remove unsupported items')}</div>
              {action('refresh', ArrowClockwiseIcon, t('刷新', 'Refresh'))}
            </>
          )}
          {item && (bucketList || folder) && action('open', FolderOpenIcon, t('打开', 'Open'))}
          {item?.kind === 'file' && item.canRead && action('open', EyeIcon, t('预览', 'Preview'))}
          {transfer && action('download', DownloadSimpleIcon, t('下载', 'Download'))}
          {object && action('share', LinkSimpleIcon, t('获取地址', 'Get URL'), undefined, source.requesterPays, source.requesterPays ? t('请求者付费连接不能签发链接', 'Unavailable on requester-pays connections') : undefined)}
          {transfer && (
            <>
              <hr />
              {action('copy', CopyIcon, t('复制', 'Copy'), mod + 'C')}
              {action('cut', ScissorsIcon, t('剪切', 'Cut'), mod + 'X')}
              {item && action('rename', PencilSimpleIcon, t('重命名', 'Rename'), 'F2')}
              {entries.length <= ossBatchEntryLimit && (
                <>
                  {action('copy-to', FilesIcon, t('复制到…', 'Copy to…'))}
                  {action('move-to', FolderOpenIcon, t('移动到…', 'Move to…'))}
                </>
              )}
            </>
          )}
          {item && action('copy-path', LinkSimpleIcon, t('复制 OSS 路径', 'Copy OSS path'))}
          {entries.every((entry) => entry.kind === 'file' && entry.identity) &&
            action('headers', FileTextIcon, t('HTTP 头', 'HTTP headers'), undefined, !canEditOssHeaders(entries), t('最多 100 个标准或低频访问文件', 'Up to 100 Standard or IA files'))}
          {folder && source.credentialKind !== 'sts' && action('grant', KeyIcon, t('签发授权码', 'Issue code'))}
          {object && item && (
            <>
              <hr />
              {action('acl', KeyIcon, t('ACL 权限', 'Permissions'))}
              {writable && action('symlink', LinkSimpleIcon, t('设置软链接', 'Create symlink'))}
              {item.canRead && item.size !== null && item.size <= 5 * 1024 * 1024 && action('edit', PencilSimpleIcon, t('编辑文本 / 另存', 'Edit text / save as'))}
              {item.canRead &&
                officePreviewExtension.test(item.location.path) &&
                action(
                  'office',
                  FileTextIcon,
                  t('Office / PDF 在线预览', 'Office / PDF preview'),
                  undefined,
                  source.endpointMode !== 'cname' || Boolean(source.requesterPays) || item.size === null || item.size > 200_000_000,
                  t('需同地域 IMM、HTTPS 自定义域名和不超过 200 MB 的对象，暂不支持请求者付费。', 'Requires same-region IMM, HTTPS CNAME and up to 200 MB. Requester Pays is unsupported.'),
                )}
              {action('versions', ClockCounterClockwiseIcon, t('版本历史', 'Version history'))}
            </>
          )}
          {entries.length <= 100 && entries.every((entry) => entry.kind === 'file' && archiveClass(entry.storageClass)) && action('restore', SnowflakeIcon, t('解冻', 'Restore'))}
          {(object || bucketList) && action('manage', GearSixIcon, bucketList ? t('管理 Bucket', 'Manage bucket') : t('属性', 'Properties'))}
          {canDeleteOss(entries) && (
            <>
              <hr />
              {action('delete', TrashIcon, t('删除', 'Delete'))}
            </>
          )}
        </>
      )}
    </MenuSurface>,
    document.body,
  );
}
