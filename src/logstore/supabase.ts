import { createClient } from '@supabase/supabase-js';
import type { HistoryEntry, LogStore, PutResult, StoredState } from './types.js';
import type { StateDoc } from './merge.js';

// Lagring i tourspillet.app_state + app_state_history (se supabase/migrations/0002_app_state.sql).
// Kun serveren bruger dette, med service-rollens nøgle.
//
// Dokumentet gemmes som JSON-TEKST (ikke jsonb), så nøglernes rækkefølge i posterne bevares præcis, som
// siden skrev dem (jsonb sorterer nøgler om — så ville sidens egen import se identiske poster som "ændrede").
//
// Gemning sker i databasefunktionen tourspillet.app_state_put i én transaktion: compare-and-set på
// version + kopi i historikken + oprydning til de seneste 50. Returnerer den nye version, eller null
// hvis en anden enhed nåede at gemme først.
export function createSupabaseStore(url: string, serviceRoleKey: string, client?: any): LogStore {
  const db = client || createClient(url, serviceRoleKey, {
    db: { schema: 'tourspillet' },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const parse = (t: unknown) => {
    if (typeof t !== 'string') return t ?? null; // tåler en kolonne, der (fejlagtigt) er jsonb
    try { return JSON.parse(t); } catch { return null; }
  };

  async function get(key: string): Promise<StoredState | null> {
    const { data, error } = await db.from('app_state').select('data, version, updated_at').eq('key', key).maybeSingle();
    if (error) throw new Error('app_state læsning: ' + error.message);
    if (!data) return null;
    return { doc: parse(data.data), version: Number(data.version), updatedAt: data.updated_at };
  }

  async function put(key: string, doc: StateDoc, expectedVersion: number, updatedBy: string | null): Promise<PutResult> {
    const { data, error } = await db.rpc('app_state_put', {
      p_key: key, p_expected: expectedVersion, p_data: JSON.stringify(doc), p_by: updatedBy,
    });
    if (error) throw new Error('app_state gemning: ' + error.message);
    if (data === null || data === undefined) {
      const cur = await get(key);
      return { ok: false, current: cur || { doc: null, version: 0, updatedAt: new Date(0).toISOString() } };
    }
    return { ok: true, version: Number(data), updatedAt: new Date().toISOString() };
  }

  async function history(key: string): Promise<HistoryEntry[]> {
    const { data, error } = await db.from('app_state_history').select('version, saved_at, saved_by')
      .eq('key', key).order('version', { ascending: false }).limit(50);
    if (error) throw new Error('app_state_history læsning: ' + error.message);
    return (data || []).map((r: any) => ({ version: Number(r.version), savedAt: r.saved_at, by: r.saved_by ?? null }));
  }

  async function getVersion(key: string, version: number): Promise<StoredState | null> {
    const { data, error } = await db.from('app_state_history').select('data, version, saved_at')
      .eq('key', key).eq('version', version).maybeSingle();
    if (error) throw new Error('app_state_history læsning: ' + error.message);
    if (!data) return null;
    return { doc: parse(data.data), version: Number(data.version), updatedAt: data.saved_at };
  }

  return { get, put, history, getVersion };
}
