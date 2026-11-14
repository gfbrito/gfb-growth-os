import { EmptyState } from '../organic/ui/StateViews';
import { useTraffic } from './ui/api';
import { MarkersCard } from './settings/MarkersCard';
import { MetasForm } from './settings/MetasForm';
import { LeadsDatasetCard } from './settings/LeadsDatasetCard';

export function TrafficSettings() {
  const ctx = useTraffic();
  if (!ctx.podeEditar) {
    return <EmptyState title="Sem permissão" description="Só a equipe da agência pode alterar as configurações de tráfego." />;
  }
  return (
    <div className="o-stack" style={{ gap: 'var(--o-s4)' }}>
      <MetasForm />
      <LeadsDatasetCard />
      <MarkersCard />
    </div>
  );
}

export default TrafficSettings;
