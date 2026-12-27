import { useSearchParams } from 'react-router-dom';
import type { Page } from '../../pages';
import { Query } from './Query';
import { Contradictions, Decisions, Entities, Gaps, Records, Repeated, Trends, Unresolved } from './tabs';
import './insights.css';

const tabs = {
  entities: ['Entities', Entities],
  trends: ['Trends', Trends],
  contradictions: ['Contradictions', Contradictions],
  repeated: ['Repeated topics', Repeated],
  unresolved: ['Unresolved research', Unresolved],
  decisions: ['Decisions', Decisions],
  gaps: ['Knowledge gaps', Gaps],
  records: ['Records', Records],
} as const;

function Insights() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab') ?? '';
  const current = Object.hasOwn(tabs, requested) ? (requested as keyof typeof tabs) : 'entities';
  const Tab = tabs[current][1];
  return (
    <div className="stack">
      <h1>Insights</h1>
      <Query />
      {/* biome-ignore lint/a11y/useSemanticElements: a labelled group of buttons; <fieldset> is for form fields and brings border and sizing styles */}
      <div className="insight-tabs" role="group" aria-label="Insight views">
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) => (
          <button key={key} type="button" aria-current={key === current ? 'page' : undefined} onClick={() => setParams({ tab: key })}>
            {tabs[key][0]}
          </button>
        ))}
      </div>
      <Tab />
    </div>
  );
}

export const insightPages: Page[] = [{ path: '/insights', label: 'Insights', component: Insights }];
