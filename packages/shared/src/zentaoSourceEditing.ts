export type ZentaoSourceEditKind = 'story' | 'task' | 'bug';

/** 禅道 V1 可验证的原单部分字段；本机规划与远端修改是不同操作。 */
export type ZentaoSourceEditField = 'title' | 'priority' | 'estimate' | 'startDate' | 'deadline' | 'severity';
export interface ZentaoSourceEditFields {
  title: string;
  priority?: number;
  estimate?: number;
  startDate?: string;
  deadline?: string;
  severity?: number;
}
export interface ZentaoSourceEditSnapshot {
  kind: ZentaoSourceEditKind;
  objectId: string;
  sourceUrl: string;
  revision: string;
  status: string;
  fields: ZentaoSourceEditFields;
  allowedFields: ZentaoSourceEditField[];
}
export interface ZentaoSourceEditRequest {
  kind: ZentaoSourceEditKind;
  objectId: string;
  expectedRevision: string;
  changes: Partial<ZentaoSourceEditFields>;
}
/** 耐久命令结果仅保存已核验身份和修订，不保留源原文或用户输入正文。 */
export interface ZentaoSourceEditResult {
  kind: ZentaoSourceEditKind;
  objectId: string;
  revision: string;
  verified: true;
}
