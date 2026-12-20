/** 创建与手动同步共用的禅道目标草稿，工时单位为小时。 */
export interface ZentaoTaskDestination {
  /** 已验证的禅道实例。 */
  instanceId: string;
  /** 禅道项目编号。 */
  projectId: string;
  /** 禅道执行编号。 */
  executionId: string;
  /** 关联的禅道需求编号，空串表示不关联。 */
  storyId: string;
  /** 预计开始日期。 */
  estStarted: string;
  /** 预计结束日期。 */
  deadline: string;
  /** 空串表示不提交预计工时，不能隐式改成零。 */
  estimate: string;
}

export function todayDate(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 每次新建均使用独立目标草稿，不继承复制来源的远端身份。 */
export function createZentaoTaskDestination(instanceId = ''): ZentaoTaskDestination {
  return { instanceId, projectId: '', executionId: '', storyId: '', estStarted: todayDate(), deadline: todayDate(), estimate: '' };
}

/** 提交前校验目标完整性，避免本地创建后才发现必填信息缺失。 */
export function isZentaoDestinationComplete(value: ZentaoTaskDestination): boolean {
  return Boolean(value.instanceId && value.projectId && value.executionId && value.estStarted && value.deadline && (value.estimate === '' || (Number.isFinite(Number(value.estimate)) && Number(value.estimate) >= 0)));
}
