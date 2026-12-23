/** 当前渲染工作区只挂载一个自动化编辑器；离开或关闭前由既有导航入口询问。 */
let automationLeaveGuard: (() => boolean) | null = null;

export function registerAutomationDraftGuard(guard: () => boolean): () => void {
  automationLeaveGuard = guard;
  return () => {
    if (automationLeaveGuard === guard) automationLeaveGuard = null;
  };
}

export function allowAutomationWorkspaceLeave(): boolean {
  return automationLeaveGuard?.() ?? true;
}
