import { lazy } from 'react';

/** 会话工作区包含 Markdown、图表和代码预览等重运行库，首次打开会话时再加载。 */
export const LazyConnectedSessionWorkspace = lazy(() => import('./SessionWorkspace.js').then((module) => ({ default: module.ConnectedSessionWorkspace })));
export const LazySessionWorkspace = lazy(() => import('./SessionWorkspace.js').then((module) => ({ default: module.SessionWorkspace })));
