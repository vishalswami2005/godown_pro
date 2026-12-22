// warehouse-sync-bridge.js
// Connects Warehouse (Inward / Outward) -> Inventory Management, Transactions Log, and Dashboard.

const WAREHOUSE_KEY = 'ssv_warehouse_v1';
const INVENTORY_KEY = 'godown:inventory';
const TRANSACTIONS_KEY = 'godown:transactions';
const DASHBOARD_KEY = 'godown:dashboard_stats';

function normalizeKey(name) {
  return String(name || '').trim().toLowerCase();
}

function readWarehouseState() {
  try {
    const raw = localStorage.getItem(WAREHOUSE_KEY);
    if (!raw) return { inw: [], out: [] };
    const parsed = JSON.parse(raw);
    return {
      inw: Array.isArray(parsed.inw) ? parsed.inw : [],
      out: Array.isArray(parsed.out) ? parsed.out : []
    };
  } catch {
    return { inw: [], out: [] };
  }
}

export function buildUnifiedGodownData(overrideData) {
  const source = overrideData || readWarehouseState();
  const inw = Array.isArray(source.inw) ? source.inw : [];
  const out = Array.isArray(source.out) ? source.out : [];

  // 1. Process Material Inward -> Inventory + Transactions Log
  for (const entry of inw) {
    const k = normalizeKey(entry.item);
    if (!k) continue;

    if (!itemMap.has(k)) {
      itemMap.set(k, {
        id: 'item_' + k.replace(/[^a-z0-9]+/g, '_'),
        name: entry.item,
        inward: 0,
        outward: 0,
        stock: 0,
        lastUpdated: entry.date || ''
      });
    }

    const rec = itemMap.get(k);
    const qty = Number(entry.qty) || 0;
    rec.inward += qty;
    rec.stock = rec.inward - rec.outward;
    if (entry.date && entry.date > rec.lastUpdated) rec.lastUpdated = entry.date;

    transactions.push({
      id: 'in_' + entry.id,
      date: entry.date || '',
      type: 'IN',
      item: rec.name,
      qty,
      challanNo: '',
      party: 'Material Inward',
      transport: '',
      lrNo: '',
      description: 'Received into warehouse',
      source: 'warehouse'
    });
  }

  // 2. Process Material Outward -> Inventory + Transactions Log
  for (const challan of out) {
    const lines = Array.isArray(challan.lines) ? challan.lines : [];
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      const k = normalizeKey(line.item);
      if (!k) continue;

      if (!itemMap.has(k)) {
        itemMap.set(k, {
          id: 'item_' + k.replace(/[^a-z0-9]+/g, '_'),
          name: line.item,
          inward: 0,
          outward: 0,
          stock: 0,
          lastUpdated: challan.date || ''
        });
      }

      const rec = itemMap.get(k);
      const qty = Number(line.qty) || 0;
      rec.outward += qty;
      rec.stock = rec.inward - rec.outward;
      if (challan.date && challan.date > rec.lastUpdated) rec.lastUpdated = challan.date;

      transactions.push({
        id: `out_${challan.id}_${idx}`,
        date: challan.date || '',
        type: 'OUT',
        item: rec.name,
        qty,
        challanNo: challan.no || '',
        party: challan.party || '',
        transport: challan.transport || '',
        lrNo: challan.lr || '',
        description: challan.desc || '',
        source: 'warehouse'
      });
    }
  }

  // Sort inventory A-Z and transactions newest-first
  const inventory = Array.from(itemMap.values()).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  transactions.sort((a, b) => String(b.date).localeCompare(String(a.date)));

  // 3. Build Dashboard KPIs
  const dashboardStats = {
    totalItems: inventory.length,
    totalInward: inventory.reduce((sum, i) => sum + i.inward, 0),
    totalOutward: inventory.reduce((sum, i) => sum + i.outward, 0),
    totalStock: inventory.reduce((sum, i) => sum + i.stock, 0),
    totalChallans: out.length,
    totalTransactions: transactions.length,
    syncedAt: new Date().toISOString()
  };

  return { inventory, transactions, dashboardStats };
}

export function syncWarehouseToApp(overrideData) {
  const payload = buildUnifiedGodownData(overrideData);

  try {
    localStorage.setItem(INVENTORY_KEY, JSON.stringify(payload.inventory));
    localStorage.setItem(TRANSACTIONS_KEY, JSON.stringify(payload.transactions));
    localStorage.setItem(DASHBOARD_KEY, JSON.stringify(payload.dashboardStats));
  } catch (err) {
    console.warn('Could not persist synced warehouse data:', err);
  }

  // Notify Dashboard, Inventory Management, and Transactions Log to re-render
  window.dispatchEvent(new CustomEvent('godown:warehouse-synced', { detail: payload }));
  return payload;
}

// Expose globally so non-module scripts can also trigger it
window.syncWarehouseToApp = syncWarehouseToApp;

// Run initial sync on page load
window.addEventListener('DOMContentLoaded', () => {
  syncWarehouseToApp();
});
