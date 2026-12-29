import type { AstraTaskRecord } from '@astra/storage';
import { projectLegacyEvolutionTask } from './evolutionTask.js';

/** 任务预览、能力检查和实际运行使用相同的结构化正文，包括只读兼容的旧提案。 */
export function taskPromptContent(record: AstraTaskRecord) {
  const task = projectLegacyEvolutionTask(record);
  return {
    taskTitle: task.title,
    taskType: task.taskType,
    taskDescription: task.description,
    defectCurrentState: task.defectCurrentState,
    defectExpectedOutcome: task.defectExpectedOutcome,
    defectReproductionSteps: task.defectReproductionSteps,
    optimizationCurrentState: task.optimizationCurrentState,
    optimizationExpectedOutcome: task.optimizationExpectedOutcome,
  };
}
