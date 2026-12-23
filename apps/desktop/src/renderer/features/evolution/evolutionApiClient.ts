import type { InputSuggestionModelOption } from '@astra/shared';
import { jsonRequest, type LocalApiTransport } from '../../transport/localApiTransport.js';
import type { EvolutionCluster, EvolutionClusterStatus, EvolutionEventDraft, EvolutionEventRecord, EvolutionOverview, EvolutionProposal, EvolutionProposalStatus, EvolutionSettings } from './evolutionContracts.js';

export interface EvolutionApiClient {
  loadOverview(proposalOffset?: number): Promise<EvolutionOverview>;
  loadEvents(kind?: string, limit?: number): Promise<EvolutionEventRecord[]>;
  recordEvents(events: EvolutionEventDraft[]): Promise<{ accepted: number }>;
  analyze(): Promise<{ outcome: { eventsExamined: number; clustersUpdated: number; proposalsCreated: number }; overview: EvolutionOverview }>;
  updateProposal(id: string, expectedRevision: number, status: EvolutionProposalStatus, note?: string | null): Promise<EvolutionProposal>;
  markProposalImplemented(id: string, expectedRevision: number): Promise<EvolutionProposal>;
  applyProposalTask(id: string, expectedRevision: number, projectId: string): Promise<{ proposal: EvolutionProposal; task: { id: string; title: string; projectId: string } }>;
  applyProposalMemory(
    id: string,
    expectedRevision: number,
    scopeKind: 'global' | 'project',
    projectId?: string,
  ): Promise<{ proposal: EvolutionProposal; memory: { id: string; memoryKey: string; scope: { kind: 'global' | 'project'; id: string }; content: string } }>;
  updateCluster(id: string, status: EvolutionClusterStatus): Promise<EvolutionCluster>;
  updateSettings(patch: Partial<EvolutionSettings>): Promise<EvolutionSettings>;
  clearEvents(): Promise<{ removed: number }>;
  loadModels(signal?: AbortSignal): Promise<{ items: InputSuggestionModelOption[]; warning: string }>;
}

export function createEvolutionApiClient(transport: LocalApiTransport): EvolutionApiClient {
  return {
    loadOverview: (proposalOffset = 0) => transport.request<EvolutionOverview>(`/api/evolution/overview${proposalOffset > 0 ? `?proposalOffset=${encodeURIComponent(String(proposalOffset))}` : ''}`),
    loadEvents: async (kind, limit) => {
      const query = new URLSearchParams();
      if (kind) query.set('kind', kind);
      if (limit) query.set('limit', String(limit));
      return (await transport.request<{ items: EvolutionEventRecord[] }>(`/api/evolution/events${query.size ? `?${query.toString()}` : ''}`)).items;
    },
    recordEvents: (events) => transport.request<{ accepted: number }>('/api/evolution/events', jsonRequest('POST', { events })),
    analyze: () => transport.request('/api/evolution/analyze', jsonRequest('POST', {})),
    updateProposal: async (id, expectedRevision, status, note) =>
      (await transport.request<{ proposal: EvolutionProposal }>(`/api/evolution/proposals/${encodeURIComponent(id)}`, jsonRequest('PATCH', { expectedRevision, status, note: note ?? null }))).proposal,
    markProposalImplemented: async (id, expectedRevision) => (await transport.request<{ proposal: EvolutionProposal }>(`/api/evolution/proposals/${encodeURIComponent(id)}/implement`, jsonRequest('POST', { expectedRevision }))).proposal,
    applyProposalTask: (id, expectedRevision, projectId) => transport.request(`/api/evolution/proposals/${encodeURIComponent(id)}/apply-task`, jsonRequest('POST', { expectedRevision, projectId })),
    applyProposalMemory: (id, expectedRevision, scopeKind, projectId) =>
      transport.request(`/api/evolution/proposals/${encodeURIComponent(id)}/apply-memory`, jsonRequest('POST', { expectedRevision, scopeKind, projectId: projectId ?? null })),
    updateCluster: async (id, status) => (await transport.request<{ cluster: EvolutionCluster }>(`/api/evolution/clusters/${encodeURIComponent(id)}`, jsonRequest('PATCH', { status }))).cluster,
    updateSettings: async (patch) => (await transport.request<{ settings: EvolutionSettings }>('/api/evolution/settings', jsonRequest('PATCH', patch))).settings,
    clearEvents: () => transport.request('/api/evolution/events', { method: 'DELETE' }),
    loadModels: (signal) => transport.request('/api/input-suggestions/models', { signal }),
  };
}
