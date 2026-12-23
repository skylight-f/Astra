import { useEffect, useState } from 'react';
import type { InputSuggestionModelOption } from '@astra/shared';
import { codexCapabilitiesChangedEvent, modelCatalogGeneration } from './modelCatalogEvents.js';

type LoadTextModels = () => Promise<InputSuggestionModelOption[]>;
type Catalog = {
  load: LoadTextModels | undefined;
  generation: number;
  status: 'loading' | 'ready' | 'failed' | 'inactive';
  models: InputSuggestionModelOption[];
};

/** 只读取调用功能真实可执行的文本目录；登录、账号和模型配置变化立即使旧目录失效。 */
export function useTextModelCatalog(load: LoadTextModels | undefined, active = true) {
  const [catalog, setCatalog] = useState<Catalog>({ load, generation: -1, status: 'inactive', models: [] });
  const valid = active && catalog.load === load && catalog.generation === modelCatalogGeneration() && catalog.status !== 'inactive';
  const loading = active && (!valid || catalog.status === 'loading');
  const failed = valid && catalog.status === 'failed';
  const models = valid && catalog.status === 'ready' ? catalog.models : [];
  function isAvailable(id: string): boolean {
    return Boolean(id && active && catalog.load === load && catalog.generation === modelCatalogGeneration() && catalog.status === 'ready' && catalog.models.some((model) => model.id === id));
  }
  useEffect(() => {
    let mounted = true;
    let sequence = 0;
    if (!active) {
      setCatalog({ load, generation: -1, status: 'inactive', models: [] });
      return;
    }
    async function refresh() {
      const request = ++sequence;
      const generation = modelCatalogGeneration();
      setCatalog({ load, generation, status: 'loading', models: [] });
      const current = () => mounted && request === sequence && generation === modelCatalogGeneration();
      try {
        if (!load) throw new Error('Model catalog unavailable');
        const models = await load();
        if (current()) setCatalog({ load, generation, status: 'ready', models });
      } catch {
        if (current()) setCatalog({ load, generation, status: 'failed', models: [] });
      }
    }
    void refresh();
    window.addEventListener(codexCapabilitiesChangedEvent, refresh);
    return () => {
      mounted = false;
      window.removeEventListener(codexCapabilitiesChangedEvent, refresh);
    };
  }, [load, active]);
  return { models, loading, failed, isAvailable };
}
