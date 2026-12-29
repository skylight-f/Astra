import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/dist/csr/ArrowCounterClockwise';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ModelOptionPresentation } from '../modelOptionPresentation.js';
import { Button } from '../ui/Button.js';
import { PopoverSurface } from '../ui/MotionPresence.js';
import { ComposerDropdown } from './ComposerDropdown.js';
import { ModelBrainIcon } from './ModelBrainIcon.js';
import { ReasoningEffortControl } from './ReasoningEffortControl.js';
import { ServiceTierIcon, ServiceTierSelect } from './ServiceTierSelect.js';
import { selectionFromEffectiveServiceTier, serviceTierOptions, serviceTierPickerValue, serviceTierSelectionValue } from './serviceTierSelection.js';
import type { CodexTaskPushModelCapability, NativeServiceTierSelection } from './sessionTypes.js';
import type { SessionUiLanguage } from './ThreadItemView.js';

interface ComposerModelPickerProps {
  language: SessionUiLanguage;
  presentation: ModelOptionPresentation<CodexTaskPushModelCapability>;
  model: CodexTaskPushModelCapability | undefined | null;
  fallbackLabel?: string;
  effort: string;
  tier: NativeServiceTierSelection;
  disabled: boolean;
  onModelChange: (value: string) => void | Promise<void>;
  onSettingsChange: (effort: string, tier: NativeServiceTierSelection) => void | Promise<void>;
}

/** 只翻译已知的通用档位，保留 Max、Ultra 等产品名称和供应商自己的取值。 */
function effortName(value: string, zh: boolean) {
  switch (value) {
    case 'none':
      return zh ? '无' : 'None';
    case 'off':
      return zh ? '关闭' : 'Off';
    case 'minimal':
      return zh ? '极低' : 'Minimal';
    case 'low':
      return zh ? '低' : 'Low';
    case 'medium':
      return zh ? '中' : 'Medium';
    case 'high':
      return zh ? '高' : 'High';
    case 'xhigh':
      return zh ? '极高' : 'Extra high';
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** 新建和已有会话共用供应商与模型名称，收起面板时也能辨认来源。 */
export function ComposerModelPicker(props: ComposerModelPickerProps) {
  const { language, presentation, model, fallbackLabel, tier, disabled, onModelChange } = props;
  const zh = language === 'zh-CN';
  const label = zh ? '模型' : 'Model';
  const fullName = model ? presentation.triggerLabel : fallbackLabel || presentation.triggerLabel || label;
  const speeds = serviceTierOptions(model, language);
  const hasSpeed = Boolean(model && (speeds.length > 1 || tier.type === 'catalog'));
  const direct = !model?.supportedReasoningEfforts.length && !hasSpeed;
  const renderMenu = (displayLabel: ReactNode = fullName) => (
    <ComposerDropdown
      label={label}
      triggerLabel={zh ? `模型：${fullName}` : `Model: ${fullName}`}
      displayLabel={displayLabel}
      className={direct ? 'session-model-direct' : 'session-model-menu'}
      triggerIcon={direct ? <ModelBrainIcon /> : undefined}
      value={presentation.selectedId}
      options={presentation.options}
      pinning={presentation.pinning}
      disabled={disabled}
      searchable
      searchPlaceholder={zh ? '搜索供应商或模型' : 'Search providers or models'}
      emptyLabel={zh ? '没有匹配模型' : 'No matching models'}
      onChange={onModelChange}
    />
  );
  // 没有运行参数时直接打开目录，切回可调模型时面板以关闭状态重新挂载。
  if (direct || !model) return renderMenu();
  return <ModelSettingsPanel {...props} model={model} renderMenu={renderMenu} speeds={speeds} hasSpeed={hasSpeed} />;
}

interface ModelSettingsPanelProps extends Pick<ComposerModelPickerProps, 'language' | 'presentation' | 'effort' | 'tier' | 'disabled' | 'onSettingsChange'> {
  model: CodexTaskPushModelCapability;
  renderMenu: (displayLabel: ReactNode) => ReactNode;
  speeds: ReturnType<typeof serviceTierOptions>;
  hasSpeed: boolean;
}

function ModelSettingsPanel({ language, presentation, model, renderMenu, speeds, hasSpeed, effort, tier, disabled, onSettingsChange }: ModelSettingsPanelProps) {
  const id = useId();
  const anchor = `--session-model-${id.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const zh = language === 'zh-CN';
  const effortLabel = zh ? '推理强度' : 'Reasoning effort';
  const efforts = model.supportedReasoningEfforts;
  const defaultEffort = efforts.find((item) => item === model.defaultReasoningEffort) ?? efforts[0] ?? '';
  const selected = efforts.includes(effort) ? effort : defaultEffort;
  const index = preview !== null && efforts[preview] ? preview : efforts.indexOf(selected);
  const current = efforts[index] ?? selected;
  const currentName = effortName(current, zh);
  const selectedName = effortName(selected, zh);
  const usageHint = zh ? '使用额度消耗更快' : 'Uses quota faster';
  const showUsageHint = current === 'ultra' || current === 'persistent';
  const defaultTier = selectionFromEffectiveServiceTier(speeds.find((item) => item.value === model.defaultServiceTier)?.value);
  const canReset = selected !== defaultEffort || serviceTierSelectionValue(tier) !== serviceTierSelectionValue(defaultTier);
  const reset = zh ? '恢复当前模型的默认推理强度和速度' : 'Reset effort and speed for this model';
  const speedValue = serviceTierPickerValue(tier, model);
  const speed = speeds.find((item) => item.value === speedValue) ?? speeds[0]!;
  const summary = [zh ? `模型：${presentation.triggerLabel}` : `Model: ${presentation.triggerLabel}`, selected && `${effortLabel} ${selectedName}`, hasSpeed && speed.label].filter(Boolean).join(' · ');

  useLayoutEffect(() => {
    if (!open) return;
    const element = panel.current;
    if (!element) return;
    if (disabled) {
      element.hidePopover();
      return;
    }
    const control = element.querySelector<HTMLInputElement>('input[type="range"]') ?? element.querySelector<HTMLButtonElement>('.session-model-menu button');
    control?.focus({ preventScroll: true });
  }, [open, disabled]);

  return (
    <span className="session-model-picker">
      <Button
        unstyled
        type="button"
        className="session-model-pill"
        aria-label={summary}
        data-icon-tooltip={open ? undefined : summary}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        disabled={disabled}
        popoverTarget={id}
        style={{ anchorName: anchor }}
      >
        {speed !== speeds[0] ? (
          <ServiceTierIcon tierId={speed.value} size={16} />
        ) : (
          <span className="session-model-compact" aria-hidden="true">
            <ModelBrainIcon />
          </span>
        )}
        <span className="session-model-name">{presentation.triggerLabel}</span>
        {selected ? (
          <span className="session-model-effort" data-effort={selected}>
            {selectedName}
          </span>
        ) : null}
      </Button>
      <PopoverSurface
        ref={panel}
        id={id}
        popover="auto"
        role="dialog"
        aria-label={zh ? '模型设置' : 'Model settings'}
        className="session-model-panel"
        data-effort={current}
        data-astra-select-host=""
        style={{ positionAnchor: anchor }}
        onToggle={(event) => {
          setOpen(event.currentTarget.matches(':popover-open'));
          setPreview(null);
        }}
      >
        {open ? (
          <>
            <div className="session-model-heading">
              <div className="session-model-speed">{hasSpeed ? <ServiceTierSelect language={language} model={model} value={tier} disabled={disabled} onChange={(next) => onSettingsChange(selected, next)} /> : null}</div>
              <div className="session-model-center">
                {renderMenu(
                  <>
                    {current && <strong>{currentName}</strong>}
                    {current === 'persistent' ? (
                      <span>{usageHint}</span>
                    ) : (
                      <span className="session-model-caption">
                        <span>{model.displayName?.trim() || model.model}</span>
                        <CaretRightIcon size={10} aria-hidden="true" />
                      </span>
                    )}
                  </>,
                )}
                {current === 'ultra' && <span className="session-model-usage-hint">{usageHint}</span>}
              </div>
              <Button
                unstyled
                type="button"
                className="session-model-reset"
                aria-label={reset}
                data-icon-tooltip={reset}
                disabled={disabled || !canReset}
                onClick={() => {
                  setPreview(null);
                  return onSettingsChange(defaultEffort, defaultTier);
                }}
              >
                <ArrowCounterClockwiseIcon size={17} aria-hidden="true" />
              </Button>
            </div>
            {efforts.length > 1 ? (
              <ReasoningEffortControl
                key={presentation.selectedId}
                efforts={efforts}
                label={effortLabel}
                valueText={showUsageHint ? `${currentName} · ${usageHint}` : currentName}
                index={index}
                disabled={disabled}
                onPreview={setPreview}
                onCommit={(next) => {
                  const value = efforts[next];
                  if (value && value !== selected) void onSettingsChange(value, tier);
                }}
              />
            ) : null}
          </>
        ) : null}
      </PopoverSurface>
    </span>
  );
}
