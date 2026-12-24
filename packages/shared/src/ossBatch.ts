import type { FileManagerEntry, FileManagerLocation } from './fileManager.js';

export type OssBatchAction = 'copy' | 'move' | 'delete';
/** 按主进程已签发的 canonical 条目选择；复核及执行之后不再接收任意对象键。 */
export type OssBatchRequest =
  | { kind: 'plan'; action: OssBatchAction; entries: FileManagerEntry[]; destination?: FileManagerLocation; renameTo?: string }
  | { kind: 'execute'; planId: string; confirmed: true; acceptNonAtomicRisk?: true }
  | { kind: 'confirm-move-delete'; moveReviewId: string; confirmed: true; acceptNonAtomicRisk: true }
  | { kind: 'status'; planId: string }
  | { kind: 'cancel'; planId: string };
export type OssBatchItemStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'failed' | 'unknown' | 'cancelled';
export interface OssBatchItemView {
  id: string;
  source: FileManagerLocation;
  destination?: FileManagerLocation;
  marker: boolean;
  size: number | null;
  copyStatus?: OssBatchItemStatus;
  deleteStatus?: OssBatchItemStatus;
  message?: string;
}
export interface OssBatchView {
  kind: 'oss-batch';
  planId: string;
  action: OssBatchAction;
  state: 'review' | 'copying' | 'move-review' | 'deleting' | 'finished' | 'cancelled' | 'expired';
  expiresAt: string;
  items: OssBatchItemView[];
  summary: { selected: number; objects: number; markers: number; bytes: number | null; copied: number; deleted: number; skipped: number; failed: number; unknown: number };
  warnings: string[];
  /** 由主进程确认复制结果后独立签发，用户必须再次明确确认删除。 */
  moveReview?: { moveReviewId: string; expiresAt: string; eligibleItemIds: string[]; message: string };
}
