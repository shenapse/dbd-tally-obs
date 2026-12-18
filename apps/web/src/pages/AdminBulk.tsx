import { useState, type FormEvent } from 'react';
import { ADMIN_BULK_CHUNK, DELETE_GRACE_DAYS, type AdminBulkAction, type AdminBulkResponse, type RegistryEntry } from '@dto/core';
import { useI18n } from '../i18n';
import { adminApi, ApiError } from '../lib/api';
import { useToast } from '../lib/toast';
import { Field } from '../components/common';

export type StatusFilter = 'all' | 'live' | 'deleted' | 'rehearsal';
export const STATUS_FILTERS: StatusFilter[] = ['all', 'live', 'deleted', 'rehearsal'];

/** Rows shown for a name/ID query and a status filter. */
export function filterEvents(events: readonly RegistryEntry[], query: string, status: StatusFilter): RegistryEntry[] {
  const q = query.trim().toLowerCase();
  return events.filter((e) => {
    if (status === 'live' && e.deletedAt) return false;
    if (status === 'deleted' && !e.deletedAt) return false;
    if (status === 'rehearsal' && !e.sandbox) return false;
    return !q || e.name.toLowerCase().includes(q) || e.id.includes(q);
  });
}

/** Names for a confirm dialog: the first few, then "and N more". */
function nameList(list: readonly RegistryEntry[], more: (n: number) => string, max = 12): string {
  const names = list.slice(0, max).map((e) => `• ${e.name}`);
  if (list.length > max) names.push(more(list.length - max));
  return names.join('\n');
}

/** Sleep for a 429's Retry-After before trying the same chunk again. */
const wait = (s: number) => new Promise((r) => setTimeout(r, s * 1000));

/**
 * Admin: delete, restore or wipe the selected events. Requests go in chunks (oldest first, so a
 * source is handled before its copies), and wait out the admin rate limit when it is hit.
 */
export function BulkBar({
  adminKey,
  events,
  selected,
  onDone,
  onClear,
}: {
  adminKey: string;
  /** All events (to find the copies that go along with a selected one). */
  events: readonly RegistryEntry[];
  /** Selected rows that are visible now. */
  selected: readonly RegistryEntry[];
  onDone: (gone: string[]) => void;
  onClear: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [wipeOpen, setWipeOpen] = useState(false);
  const [typed, setTyped] = useState('');

  const live = selected.filter((e) => !e.deletedAt);
  const deleted = selected.filter((e) => !!e.deletedAt);
  const ids = new Set(selected.map((e) => e.id));
  const more = (n: number) => t('admin.bulkMore', { n });

  /** Live copies (not selected) that a delete of `roots` takes along. */
  const liveCopiesOf = (roots: readonly RegistryEntry[]): RegistryEntry[] => {
    const out: RegistryEntry[] = [];
    const seen = new Set(roots.map((r) => r.id));
    const walk = (src: string) => {
      for (const e of events) {
        if (e.sandboxOf === src && !e.deletedAt && !seen.has(e.id)) {
          seen.add(e.id);
          out.push(e);
          walk(e.id);
        }
      }
    };
    for (const r of roots) walk(r.id);
    return out;
  };
  /** Deleted copies (not selected) wiped or restored together with `roots`. */
  const deletedWith = (roots: readonly RegistryEntry[]) => {
    const r = new Set(roots.map((x) => x.id));
    return events.filter((e) => e.deletedWith && r.has(e.deletedWith) && !ids.has(e.id));
  };

  const run = async (action: AdminBulkAction, list: readonly RegistryEntry[]) => {
    const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt);
    const sum: AdminBulkResponse = { done: [], skipped: [], failed: [] };
    setProgress({ done: 0, total: sorted.length });
    try {
      for (let i = 0; i < sorted.length; i += ADMIN_BULK_CHUNK) {
        const chunk = sorted.slice(i, i + ADMIN_BULK_CHUNK).map((e) => e.id);
        for (;;) {
          try {
            const r = await adminApi.bulk(adminKey, { action, ids: chunk });
            sum.done.push(...r.done);
            sum.skipped.push(...r.skipped);
            sum.failed.push(...r.failed);
            break;
          } catch (e) {
            if (e instanceof ApiError && e.status === 429) {
              toast.push('info', t('admin.bulkWaiting', { s: e.retryAfter ?? 60 }));
              await wait(e.retryAfter ?? 60);
              continue;
            }
            throw e;
          }
        }
        setProgress({ done: Math.min(sorted.length, i + ADMIN_BULK_CHUNK), total: sorted.length });
      }
    } catch (e) {
      toast.error(e);
    } finally {
      setProgress(null);
      const msg = t('admin.bulkResult', { done: sum.done.length, skipped: sum.skipped.length, failed: sum.failed.length });
      toast.push(sum.failed.length ? 'error' : 'success', msg);
      // Keep the selection after delete/restore (e.g. delete, then wipe); wiped rows are gone.
      onDone(action === 'purge' ? sum.done : []);
    }
  };

  const del = () => {
    const copies = liveCopiesOf(live);
    let q = `${t('admin.bulkConfirmDelete', { n: live.length, days: DELETE_GRACE_DAYS })}\n\n${nameList(live, more)}`;
    if (copies.length) q += `\n\n${t('admin.bulkDeleteCopies', { n: copies.length, names: copies.map((c) => c.name).join(', ') })}`;
    if (deleted.length) q += `\n\n${t('admin.bulkSkipDeleted', { n: deleted.length })}`;
    if (confirm(q)) void run('delete', live);
  };
  const restore = () => void run('restore', deleted);

  const wipeCount = deleted.length;
  const wipeCopies = deletedWith(deleted);
  const submitWipe = (e: FormEvent) => {
    e.preventDefault();
    if (typed.trim() !== String(wipeCount)) return;
    setWipeOpen(false);
    setTyped('');
    void run('purge', deleted);
  };

  const busy = progress !== null;
  return (
    <div className="bulk-bar stack">
      <div className="row wrap">
        <strong>{t('admin.bulkSelected', { n: selected.length })}</strong>
        <button type="button" className="btn-sm btn-danger" disabled={busy || live.length === 0} onClick={del}>
          {t('admin.bulkDelete', { n: live.length })}
        </button>
        <button type="button" className="btn-sm" disabled={busy || deleted.length === 0} onClick={restore}>
          {t('admin.bulkRestore', { n: deleted.length })}
        </button>
        <button
          type="button"
          className="btn-sm btn-danger"
          disabled={busy || deleted.length === 0}
          aria-expanded={wipeOpen}
          onClick={() => setWipeOpen((o) => !o)}
        >
          {t('admin.bulkPurge', { n: deleted.length })}
        </button>
        <button type="button" className="btn-sm btn-ghost" disabled={busy} onClick={onClear}>
          {t('admin.bulkClear')}
        </button>
        {progress && <span className="muted small">{t('admin.bulkProgress', progress)}</span>}
      </div>
      {wipeOpen && wipeCount > 0 && (
        <form className="notice error stack" onSubmit={submitWipe}>
          <p>{t('admin.bulkConfirmPurge', { n: wipeCount })}</p>
          <pre className="bulk-names">{nameList(deleted, more)}</pre>
          {wipeCopies.length > 0 && <p>{t('admin.bulkPurgeCopies', { n: wipeCopies.length })}</p>}
          {live.length > 0 && <p>{t('admin.bulkSkipLive', { n: live.length })}</p>}
          <Field label={t('admin.bulkTypeCount', { n: wipeCount })}>
            <input
              inputMode="numeric"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoComplete="off"
              aria-invalid={typed.trim() !== '' && typed.trim() !== String(wipeCount)}
            />
          </Field>
          <div className="row">
            <button className="btn-danger" disabled={typed.trim() !== String(wipeCount)}>
              {t('admin.bulkPurgeConfirm', { n: wipeCount })}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                setWipeOpen(false);
                setTyped('');
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
