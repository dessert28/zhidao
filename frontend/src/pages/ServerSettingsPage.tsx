import ServerUrlCard from '../components/ServerUrlCard';
import { PageHeader } from '../components/ui/PageHeader';

export default function ServerSettingsPage() {
  return (
    <div className="space-y-5">
      <PageHeader title="服务器设置" />
      <ServerUrlCard />
    </div>
  );
}
