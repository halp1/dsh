import { quotaCategory } from '../pool.js';

/** The quota the composer shows for a model: its own category until full, then on-demand. */
export function selectDockQuotas(meters, model) {
  const list = Array.isArray(meters) ? meters : [];
  const primaryKey = model ? quotaCategory(model) : 'api';
  const primary = list.find(item => item.key === primaryKey);
  const onDemand = list.find(item => item.key === 'onDemand');
  const primaryExhausted = typeof primary?.percent === 'number' && primary.percent >= 100;
  const activeKey = primaryExhausted ? 'onDemand' : primaryKey;
  const active = primaryExhausted ? onDemand : primary;
  return { primaryKey, primary, onDemand, primaryExhausted, activeKey, active };
}
