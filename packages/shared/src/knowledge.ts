import type { InputSuggestionModelOption } from './inputSuggestion.js';

export const knowledgeDocumentKinds = ['document', 'faq'] as const;
export type KnowledgeDocumentKind = (typeof knowledgeDocumentKinds)[number];

export const knowledgeTextExtensions = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'log'] as const;
export const knowledgeImageExtensions = ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff', 'bmp', 'heic'] as const;
export const knowledgeFileExtensions = [...knowledgeTextExtensions, ...knowledgeImageExtensions, 'pdf', 'docx'] as const;
export const knowledgeDocumentTextLimit = 500_000;
export const knowledgeImportBatchLimit = 10;
export const knowledgeFileByteLimit = 2 * 1024 * 1024;
export const knowledgeScanByteLimit = 20 * 1024 * 1024;

/** 按既有 FTS 片段规则切分原文，并记录 UTF-16 偏移供阅读器精确定位。
 * 840 个 Unicode code point 步进、1000 个窗口、trim 和跳过空片段，均与历史索引一致；编号仍从 1 开始。
 */
export function knowledgePassagesWithOffsets(content: string): { text: string; start: number; end: number }[] {
  const characters = Array.from(content);
  const passages: { text: string; start: number; end: number }[] = [];
  let offset = 0;
  for (let i = 0; i < characters.length; i += 840) {
    const raw = characters.slice(i, i + 1000).join('');
    const text = raw.trim();
    if (text) {
      const start = offset + raw.length - raw.trimStart().length;
      passages.push({ text, start, end: start + text.length });
    }
    if (i + 1000 >= characters.length) break;
    offset += characters.slice(i, i + 840).join('').length;
  }
  return passages;
}

/** 只有当前版本的指定片段与真实摘录逐字一致时才可标记为精确位置。 */
export function locateKnowledgePassage(content: string, passage: number, excerpt: string): { start: number; end: number } | undefined {
  if (!Number.isSafeInteger(passage) || passage < 1 || !excerpt) return undefined;
  const match = knowledgePassagesWithOffsets(content)[passage - 1];
  if (!match || match.text !== excerpt || content.slice(match.start, match.end) !== excerpt) return undefined;
  return { start: match.start, end: match.end };
}

export interface KnowledgeLibraryInput {
  name: string;
  description: string;
}

export interface KnowledgeLibrary extends KnowledgeLibraryInput {
  id: string;
  directoryPath: string | null;
  revision: number;
  documentCount: number;
  updatedAt: string;
}

export interface KnowledgeDocumentInput {
  title: string;
  kind: KnowledgeDocumentKind;
  content: string;
  tags: string[];
  sourceName: string | null;
}

export interface KnowledgeDocumentSummary extends Omit<KnowledgeDocumentInput, 'content'> {
  id: string;
  directoryFile: string | null;
  libraryId: string;
  revision: number;
  updatedAt: string;
}

export interface KnowledgeDocument extends KnowledgeDocumentSummary {
  content: string;
}

/** 本机资料的稳定引用：片段编号从 1 开始，且只在对应文档修订中有效。 */
export interface KnowledgeCitationRef {
  libraryId: string;
  documentId: string;
  revision: number;
  passage: number;
}

/** 经过服务端复核的本机资料片段；添加引用不等于授权发送摘录。 */
export interface KnowledgeCitation extends KnowledgeCitationRef {
  title: string;
  libraryName: string;
  excerpt: string;
}

export interface KnowledgeMatch extends KnowledgeCitationRef {
  title: string;
  kind: KnowledgeDocumentKind;
  excerpt: string;
}

export const knowledgeSearchModes = ['hybrid', 'semantic', 'keyword'] as const;
export type KnowledgeSearchMode = (typeof knowledgeSearchModes)[number];

export interface KnowledgeIndexProgress {
  indexed: number;
  total: number;
  running: boolean;
  error?: string;
}

export interface KnowledgeVectorStatus extends KnowledgeIndexProgress {
  model: string | null;
}

export interface KnowledgeRelation {
  subject: string;
  relation: string;
  object: string;
  evidence: string;
}

export interface KnowledgeGraphEdge extends KnowledgeRelation, KnowledgeCitationRef {
  title: string;
}

export interface KnowledgeGraphStatus extends KnowledgeIndexProgress {
  edges: KnowledgeGraphEdge[];
}

export const knowledgeShareRoles = ['viewer', 'editor', 'admin'] as const;
export type KnowledgeShareRole = (typeof knowledgeShareRoles)[number];

export interface KnowledgeTeamConnection {
  id: string;
  name: string;
  address: string;
  memberName: string;
}

export interface KnowledgeTeamHostSettings {
  name: string;
  address: string;
  port: number;
}

export interface KnowledgeTeamMember {
  id: string;
  name: string;
  expiresAt: string;
  joinedAt: string | null;
}

export interface KnowledgeTeamGrant {
  memberId: string;
  libraryId: string;
  role: KnowledgeShareRole;
}

export interface KnowledgeTeamHostStatus {
  running: boolean;
  settings: KnowledgeTeamHostSettings | null;
  addresses: Array<{ address: string; name: string }>;
  members: KnowledgeTeamMember[];
  grants: KnowledgeTeamGrant[];
}

export interface KnowledgeTeamLibrary {
  id: string;
  name: string;
  description: string;
  documentCount: number;
  role: KnowledgeShareRole;
}

export interface KnowledgeTeamDocument {
  id: string;
  title: string;
  kind: KnowledgeDocumentKind;
  revision: number;
}

export interface KnowledgeTeamDocumentPreview extends KnowledgeTeamDocument {
  text: string;
  editable: boolean;
}

export interface KnowledgeTeamMatch {
  documentId: string;
  title: string;
  excerpt: string;
  passage: number;
}

export interface KnowledgeAnswer {
  answer: string | null;
  sources: KnowledgeMatch[];
}

/** 知识库模型入口与会话、设置共用同一模型目录字段。 */
export type KnowledgeModelOption = InputSuggestionModelOption;

/** 建库请求只返回库编号，目录扫描与落库在后台进行。 */
export interface KnowledgeDirectoryCreateResult {
  id: string;
}

/** 目录后台扫描的进度，供界面轮询并决定何时刷新资料列表。 */
export interface KnowledgeDirectoryProgress {
  running: boolean;
  stage?: 'documents' | 'scans';
  total?: number;
  revision?: number;
  indexed?: number;
  skipped?: number;
  error?: string;
}
