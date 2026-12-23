import type { KnowledgeCitation, KnowledgeCitationRef } from '@astra/shared';

const citationPrefix = '#astra-knowledge-reference?';
export const openKnowledgeReferenceEvent = 'astra:knowledge:open-reference';
const localId = /^[a-zA-Z0-9_-]{1,64}$/u;

/** 普通草稿只保存本机来源标识；不把正文当成隐形模型上下文。 */
export function knowledgeReferenceMarkdown(citation: KnowledgeCitation, includeExcerpt: boolean): string {
  const parameters = new URLSearchParams({
    library: citation.libraryId,
    document: citation.documentId,
    revision: String(citation.revision),
    passage: String(citation.passage),
  });
  const title = citation.title
    .replace(/[\r\n\t]+/gu, ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]');
  const link = `[${title}](${citationPrefix}${parameters.toString()})`;
  if (!includeExcerpt) return link;
  const quote = citation.excerpt
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  return `${link}\n\n${quote}`;
}

/** Markdown 中仅识别本机精确引用，不把其他 URL 交给知识库或外部浏览器。 */
export function parseKnowledgeReferenceLink(href: string): KnowledgeCitationRef | null {
  if (!href.startsWith(citationPrefix) || href.length > 300) return null;
  const parameters = new URLSearchParams(href.slice(citationPrefix.length));
  if ([...parameters].length !== 4) return null;
  const libraryId = parameters.get('library') ?? '';
  const documentId = parameters.get('document') ?? '';
  const revision = Number(parameters.get('revision'));
  const passage = Number(parameters.get('passage'));
  if (!localId.test(libraryId) || !localId.test(documentId) || !Number.isSafeInteger(revision) || revision < 1 || !Number.isSafeInteger(passage) || passage < 1) return null;
  return { libraryId, documentId, revision, passage };
}

export function appendKnowledgeReferenceText(current: string, reference: string): string {
  if (current.split('\n').includes(reference) || current === reference || current.endsWith(`\n\n${reference}`)) return current;
  return current.trimEnd() ? `${current.trimEnd()}\n\n${reference}` : reference;
}
