/** 图表运行库按需加载并复用，用于在上游静默回退之前说明加载或语法错误。 */
let mermaidRuntimeProbe: Promise<(typeof import('mermaid'))['default'] | null> | null = null;

/** 返回实际运行库，完成态直接用其解析接口核对语法，不依赖图标或等待时长判断成功。 */
export function ensureMermaidRuntime(): NonNullable<typeof mermaidRuntimeProbe> {
  mermaidRuntimeProbe ??= import('mermaid').then((module) => module.default).catch(() => null);
  return mermaidRuntimeProbe;
}

/** 预载首屏闭合图表的运行库与语法模块，绘制沿用主题感知的共享图表组件。 */
export async function preloadConversationDiagram(text: string): Promise<void> {
  const source = /^ {0,3}(`{3,}|~{3,})[ \t]*mermaid[ \t]*\r?\n([\s\S]*?)^ {0,3}\1[ \t]*\r?$/imu.exec(text)?.[2];
  if (source) await (await ensureMermaidRuntime())?.parse(source, { suppressErrors: true });
}
