import { useEffect, useState } from 'react';
import { api, type PlanInfo } from './api';

export function usePlan() {
  const [plan, setPlan] = useState<PlanInfo | null>(null);
  useEffect(() => {
    api<PlanInfo>('/api/public/plan').then(setPlan, () => {});
  }, []);
  return plan;
}

export function priceLabel(p: PlanInfo | null) {
  if (!p) return '';
  return p.interval === 'lifetime' ? `${p.price} lifetime` : `${p.price}/${p.interval}`;
}
