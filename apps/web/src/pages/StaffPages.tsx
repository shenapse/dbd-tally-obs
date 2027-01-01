import { useState } from 'react';
import { useI18n, type MessageKey } from '../i18n';
import { EventPage } from '../components/EventPage';
import { panelId, tabId, Tabs } from '../components/common';
import { TextsTab } from '../components/Texts';
import { OpenInputContext } from '../lib/openInput';
import { OpenStagesContext } from '../lib/openTab';
import { InputConsole, SEL_KEY } from './input/InputConsole';
import { Bracket } from './staff/Bracket';
import { EventSettings } from './staff/EventSettings';
import { Groups } from './staff/Groups';
import { LinksManager } from './staff/LinksManager';
import { Matchups } from './staff/Matchups';
import { Pools } from './staff/Pools';
import { Results } from './staff/Results';
import { Stages } from './staff/Stages';
import { Teams } from './staff/Teams';

type TabId = 'settings' | 'pools' | 'links' | 'teams' | 'stages' | 'groups' | 'bracket' | 'matchups' | 'results' | 'input' | 'texts';

const OPERATOR_TABS: TabId[] = ['teams', 'stages', 'groups', 'bracket', 'matchups', 'results', 'input', 'texts'];
const ORGANIZER_TABS: TabId[] = ['settings', 'pools', 'links', ...OPERATOR_TABS];

const VIEWS: Record<TabId, () => React.JSX.Element> = {
  settings: EventSettings,
  pools: Pools,
  links: LinksManager,
  teams: Teams,
  stages: Stages,
  groups: Groups,
  bracket: Bracket,
  matchups: Matchups,
  results: Results,
  input: InputConsole,
  texts: TextsTab,
};

function TabbedStaff({ tabs, storageKey }: { tabs: TabId[]; storageKey: string }) {
  const { t } = useI18n();
  const [tab, setTab] = useState<TabId>(() => {
    const saved = sessionStorage.getItem(storageKey) as TabId | null;
    return saved && tabs.includes(saved) ? saved : tabs[0]!;
  });
  const choose = (k: TabId) => {
    setTab(k);
    sessionStorage.setItem(storageKey, k);
  };
  const openInput = (matchupId: string) => {
    sessionStorage.setItem(SEL_KEY, matchupId);
    choose('input');
  };
  const View = VIEWS[tab];
  return (
    <OpenInputContext.Provider value={openInput}>
      <Tabs tabs={tabs.map((id) => ({ id, label: t(`tab.${id}` as MessageKey) }))} active={tab} onChange={choose} label={t('a11y.sections')} />
      <main className="content" id={panelId('main')} role="tabpanel" aria-labelledby={tabId('main', tab)}>
        <OpenStagesContext.Provider value={tabs.includes('stages') ? () => choose('stages') : null}>
          <View />
        </OpenStagesContext.Provider>
      </main>
    </OpenInputContext.Provider>
  );
}

export function OrganizerPage() {
  const { t } = useI18n();
  return (
    <EventPage title={t('role.organizer')} allowed={['organizer']}>
      {() => <TabbedStaff tabs={ORGANIZER_TABS} storageKey="dto.tab.organizer" />}
    </EventPage>
  );
}

export function OperatorPage() {
  const { t } = useI18n();
  return (
    <EventPage title={t('role.operator')} allowed={['operator', 'organizer']}>
      {() => <TabbedStaff tabs={OPERATOR_TABS} storageKey="dto.tab.operator" />}
    </EventPage>
  );
}

export function InputPage() {
  const { t } = useI18n();
  return (
    <EventPage title={t('input.title')} allowed={['inputter', 'operator', 'organizer']}>
      {() => (
        <main className="content">
          <InputConsole />
        </main>
      )}
    </EventPage>
  );
}
