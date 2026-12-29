import { InfinityIcon } from '@phosphor-icons/react/dist/csr/Infinity';
import { useEffect, useEffectEvent, useRef, type CSSProperties } from 'react';

interface ReasoningEffortControlProps {
  label: string;
  valueText: string;
  efforts: readonly string[];
  index: number;
  disabled: boolean;
  onPreview: (index: number | null) => void;
  onCommit: (index: number) => void;
}

/** 档位由模型目录决定。拖动只更新面板预览，释放或键盘切换时才保存设置。 */
export function ReasoningEffortControl({ label, valueText, efforts, index, disabled, onPreview, onCommit }: ReasoningEffortControlProps) {
  const sliderRef = useRef<HTMLInputElement>(null);
  const last = Math.max(1, efforts.length - 1);
  // ∞ 是目录提供的最后一档，和普通刻度共用原生滑杆的点击、拖动与键盘操作。
  const hasPersistent = efforts.at(-1) === 'persistent';
  const trackEnd = hasPersistent && index !== last ? last - 1 : last;
  const commit = useEffectEvent((next: number) => {
    onPreview(null);
    if (!disabled) onCommit(next);
  });

  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    const change = () => commit(slider.valueAsNumber);
    slider.addEventListener('change', change);
    return () => slider.removeEventListener('change', change);
  }, []);

  return (
    <div className="session-effort-slider">
      <div className="session-effort-track" aria-hidden="true" style={{ '--session-effort-end': trackEnd / last, '--session-effort-progress': index / last } as CSSProperties}>
        {efforts.map((effort, step) => (effort === 'persistent' ? null : <span key={effort} data-filled={step <= index} style={{ '--session-effort-step': step / last } as CSSProperties} />))}
      </div>
      <input
        ref={sliderRef}
        type="range"
        min={0}
        max={last}
        step={1}
        value={index}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={valueText}
        onPointerCancel={() => onPreview(null)}
        onChange={(event) => onPreview(event.currentTarget.valueAsNumber)}
      />
      {hasPersistent && (
        <span className="session-effort-infinity" aria-hidden="true">
          <InfinityIcon size={16} />
        </span>
      )}
    </div>
  );
}
