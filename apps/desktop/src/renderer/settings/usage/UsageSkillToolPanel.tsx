import { PuzzlePieceIcon as PuzzlePiece } from '@phosphor-icons/react/dist/csr/PuzzlePiece';
import type { UsageLanguage } from './usageFormat.js';

/** AgentDesk 的 Skill / 工具使用看板；Astra 账本尚无这些事件时保留诚实空态。 */
export function UsageSkillToolPanel(props: { language: UsageLanguage }) {
  const zh = props.language === 'zh-CN';
  return (
    <div className="astra-usage-skill-board">
      <section className="astra-usage-card astra-usage-skill-card" aria-label={zh ? 'Skill 使用 TOP20' : 'Skill usage TOP20'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <PuzzlePiece size={18} weight="regular" aria-hidden="true" />
            <strong>{zh ? 'Skill 使用 TOP20' : 'Skill usage TOP20'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>Token</small>
            <span>Skill.md Token</span>
          </span>
        </header>
        <div className="astra-usage-chart-empty" role="status">
          <PuzzlePiece size={22} weight="regular" aria-hidden="true" />
          <strong>{zh ? '暂无 Skill 加载' : 'No Skill loads'}</strong>
          <small>{zh ? 'Astra 用量账本当前只记录模型消耗，尚未记录 Skill 加载事件与 SKILL.md Token 估算。' : 'Astra usage ledger records model consumption only; Skill load events and SKILL.md token estimates are not recorded yet.'}</small>
        </div>
      </section>
      <section className="astra-usage-card astra-usage-skill-card" aria-label={zh ? '工具使用 TOP20' : 'Tool usage TOP20'}>
        <header className="astra-usage-card-header">
          <span className="astra-usage-card-title">
            <PuzzlePiece size={18} weight="regular" aria-hidden="true" />
            <strong>{zh ? '工具使用 TOP20' : 'Tool usage TOP20'}</strong>
          </span>
          <span className="astra-usage-info-chip">
            <small>{zh ? '次数' : 'Calls'}</small>
            <span>TOP20</span>
          </span>
        </header>
        <div className="astra-usage-chart-empty" role="status">
          <PuzzlePiece size={22} weight="regular" aria-hidden="true" />
          <strong>{zh ? '暂无工具调用记录' : 'No tool calls'}</strong>
          <small>{zh ? 'Astra 用量账本尚未记录工具调用事件，暂无法展示工具使用排行。' : 'Astra usage ledger does not record tool call events yet, so tool ranking is unavailable.'}</small>
        </div>
      </section>
    </div>
  );
}
