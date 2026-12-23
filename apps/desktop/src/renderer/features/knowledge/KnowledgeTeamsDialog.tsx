import { useId, useState } from 'react';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import type { KnowledgeLibrary } from '@astra/shared';
import { Button } from '../../ui/Button.js';
import { ModalPortal } from '../../ui/ModalPortal.js';
import { KnowledgeTeamHostPanel } from './KnowledgeTeamHostPanel.js';
import { KnowledgeTeamMemberPanel } from './KnowledgeTeamMemberPanel.js';
import type { KnowledgeApiClient } from './knowledgeApiClient.js';

export function KnowledgeTeamsDialog({ client, libraries, selectedLibrary, zh, close }: { client: KnowledgeApiClient; libraries: KnowledgeLibrary[]; selectedLibrary: string; zh: boolean; close(): void }) {
  const title = useId();
  const [pane, setPane] = useState<'host' | 'member'>('host');
  return (
    <ModalPortal onDismiss={close} role="dialog" aria-labelledby={title}>
      <section className="astra-form-dialog knowledge-team-dialog astra-solid-form-surface" data-modal-surface="dialog">
        <header>
          <h2 id={title}>{zh ? '团队共享' : 'Team sharing'}</h2>
          <Button className="astra-form-dialog-close" aria-label={zh ? '关闭' : 'Close'} onClick={close}>
            <XIcon size={16} aria-hidden="true" />
          </Button>
        </header>
        <div className="astra-form-fields knowledge-team-body">
          <div className="knowledge-view-switch" role="group" aria-label={zh ? '团队共享视图' : 'Team sharing view'}>
            <Button unstyled aria-pressed={pane === 'host'} onClick={() => setPane('host')}>
              {zh ? '本机托管' : 'Host on this computer'}
            </Button>
            <Button unstyled aria-pressed={pane === 'member'} onClick={() => setPane('member')}>
              {zh ? '连接团队' : 'Connect to a team'}
            </Button>
          </div>
          {pane === 'host' ? <KnowledgeTeamHostPanel client={client} libraries={libraries} selectedLibrary={selectedLibrary} zh={zh} /> : <KnowledgeTeamMemberPanel client={client} zh={zh} />}
        </div>
        <footer>
          <Button onClick={close}>{zh ? '关闭' : 'Close'}</Button>
        </footer>
      </section>
    </ModalPortal>
  );
}
