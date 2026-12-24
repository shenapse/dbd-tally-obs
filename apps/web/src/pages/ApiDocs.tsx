import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { EVENT_ID_RE } from '@dto/core';
import { useI18n } from '../i18n';
import { LangToggle } from '../components/common';
import { CodeBox, curlExamples } from '../components/LinkUrls';

// Minimal OpenAPI 3.x shapes: only what this page renders. Unknown fields are ignored.
interface Schema {
  $ref?: string;
  type?: string | string[];
  items?: Schema;
  enum?: unknown[];
  oneOf?: Schema[];
  anyOf?: Schema[];
  format?: string;
}
interface Param {
  $ref?: string;
  name?: string;
  in?: string;
  required?: boolean;
  description?: string;
  schema?: Schema;
}
interface Media {
  schema?: Schema;
}
interface Operation {
  summary?: string;
  description?: string;
  tags?: string[];
  parameters?: Param[];
  requestBody?: { description?: string; required?: boolean; content?: Record<string, Media> };
  responses?: Record<string, { description?: string; content?: Record<string, Media> }>;
  security?: Record<string, string[]>[];
}
interface OpenApi {
  openapi?: string;
  info?: { title?: string; version?: string; description?: string };
  servers?: { url: string; description?: string }[];
  paths?: Record<string, Record<string, Operation | Param[] | string>>;
  components?: { parameters?: Record<string, Param>; securitySchemes?: Record<string, { type?: string; scheme?: string; description?: string }> };
  security?: Record<string, string[]>[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const;
const SPEC_URL = '/api/openapi.json';

/** Short label for a schema: `Ref`, `type[]`, `a | b`, or enum values. */
function schemaLabel(s: Schema | undefined): string {
  if (!s) return '';
  if (s.$ref) return s.$ref.split('/').pop() ?? s.$ref;
  if (s.enum) return s.enum.map((v) => JSON.stringify(v)).join(' | ');
  const alts = s.oneOf ?? s.anyOf;
  if (alts) return alts.map(schemaLabel).join(' | ');
  const type = Array.isArray(s.type) ? s.type.join(' | ') : s.type;
  if (type === 'array') return `${schemaLabel(s.items) || 'any'}[]`;
  return [type, s.format && `(${s.format})`].filter(Boolean).join(' ');
}

/** Inline spans: `code` and **bold**. */
function inline(line: string): ReactNode[] {
  return line.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith('`') && part.endsWith('`') && part.length > 1 ? (
      <code key={i}>{part.slice(1, -1)}</code>
    ) : part.startsWith('**') && part.endsWith('**') && part.length > 3 ? (
      <strong key={i}>{part.slice(2, -2)}</strong>
    ) : (
      <Fragment key={i}>{part}</Fragment>
    ),
  );
}

/**
 * Very small Markdown subset, enough for the API descriptions: `#` headings, paragraphs,
 * "- " lists (indented lines continue an item), ``` fenced code, `code` and **bold** spans.
 */
function RichText({ text }: { text?: string }) {
  if (!text) return null;
  const out: ReactNode[] = [];
  let para: string[] = [];
  let items: string[] = [];
  const flush = () => {
    if (para.length) out.push(<p key={out.length}>{inline(para.join(' '))}</p>);
    if (items.length)
      out.push(
        <ul key={out.length}>
          {items.map((it, k) => (
            <li key={k}>{inline(it)}</li>
          ))}
        </ul>,
      );
    para = [];
    items = [];
  };
  const lines = text.trim().split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim().startsWith('```')) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !lines[i]!.trim().startsWith('```')) code.push(lines[i]!);
      out.push(<pre key={out.length} className="mono docs-pre">{code.join('\n')}</pre>);
    } else if (!line.trim()) flush();
    else if (/^#{1,6}\s/.test(line)) {
      flush();
      out.push(<h4 key={out.length}>{inline(line.replace(/^#+\s+/, ''))}</h4>);
    } else if (/^\s*[-*] /.test(line)) {
      if (para.length) flush();
      items.push(line.replace(/^\s*[-*] /, ''));
    } else if (items.length && /^\s+/.test(line)) items[items.length - 1] += ` ${line.trim()}`;
    else {
      if (items.length) flush();
      para.push(line.trim());
    }
  }
  flush();
  return <>{out}</>;
}

function securityLabel(sec: Record<string, string[]>[] | undefined, noAuth: string): string {
  if (!sec) return '';
  if (sec.length === 0 || sec.every((r) => Object.keys(r).length === 0)) return noAuth;
  return sec.map((r) => Object.keys(r).join(' + ')).join(' / ');
}

export function ApiDocs() {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const [spec, setSpec] = useState<OpenApi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [eventId, setEventId] = useState(() => {
    const e = params.get('event') ?? '';
    return EVENT_ID_RE.test(e) ? e : '';
  });

  useEffect(() => {
    let alive = true;
    fetch(SPEC_URL)
      .then(async (r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return (await r.json()) as OpenApi;
      })
      .then((j) => alive && setSpec(j))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, []);

  const ex = curlExamples(location.origin, eventId || '<EVENT_ID>', '$TOKEN');
  const tokenLine = 'TOKEN=<API token>';

  return (
    <div className="page narrow docs">
      <header className="topbar">
        <div className="brand">
          <Link to="/" className="brand-app">
            {t('app.name')}
          </Link>
          <span className="brand-event">{t('docs.title')}</span>
        </div>
        <LangToggle />
      </header>
      <main className="stack">
        <section className="card stack">
          <h1>{spec?.info?.title ?? t('docs.title')}</h1>
          {spec?.info?.version && <div className="muted small">v{spec.info.version}</div>}
          <p>{t('docs.intro')}</p>
        </section>

        <section className="card stack">
          <h2>{t('docs.quickstart')}</h2>
          <label className="field">
            <span>{t('docs.eventId')}</span>
            <input className="mono" value={eventId} placeholder="<EVENT_ID>" maxLength={32} onChange={(e) => setEventId(e.target.value.trim())} />
          </label>
          <CodeBox label={t('docs.snapshotEx')} value={`${tokenLine}\n${ex.snapshot}`} />
          <CodeBox label={t('docs.logEx')} value={`${tokenLine}\n${ex.log}`} />
          <CodeBox label={t('docs.overlayEx')} value={`${tokenLine}\n${ex.overlay}`} />
          <CodeBox label={t('docs.delayEx')} value={`${tokenLine}\n${ex.delay}`} />
        </section>

        <section className="card stack">
          <h2>{t('docs.auth')}</h2>
          <p>{t('docs.authBody')}</p>
          <h2>{t('docs.delay')}</h2>
          <p>{t('docs.delayBody')}</p>
        </section>

        {error && <p className="notice error">{t('docs.loadError', { error })}</p>}
        {!spec && !error && <p className="muted">{t('common.loading')}</p>}
        {spec && <SpecView spec={spec} />}

        <p className="small">
          <a href={SPEC_URL} target="_blank" rel="noreferrer">
            {t('docs.raw')} ↗
          </a>
        </p>
      </main>
    </div>
  );
}

function SpecView({ spec }: { spec: OpenApi }) {
  const { t } = useI18n();
  const schemes = spec.components?.securitySchemes ?? {};
  const ops: { path: string; method: string; op: Operation; shared: Param[] }[] = [];
  for (const [path, item] of Object.entries(spec.paths ?? {})) {
    const shared = Array.isArray(item.parameters) ? (item.parameters as Param[]) : [];
    for (const method of METHODS) {
      const op = item[method];
      if (op && typeof op === 'object' && !Array.isArray(op)) ops.push({ path, method, op, shared });
    }
  }
  const byTag = new Map<string, typeof ops>();
  for (const o of ops) {
    const tag = o.op.tags?.[0] ?? '';
    byTag.set(tag, [...(byTag.get(tag) ?? []), o]);
  }
  const resolve = (p: Param): Param => (p.$ref ? (spec.components?.parameters?.[p.$ref.split('/').pop() ?? ''] ?? p) : p);

  return (
    <>
      {(spec.info?.description || Object.keys(schemes).length > 0 || spec.servers?.length) && (
        <section className="card stack docs-text">
          <RichText text={spec.info?.description} />
          {Object.entries(schemes).map(([name, s]) => (
            <div key={name}>
              <strong className="mono">{name}</strong> <span className="muted small">{[s.type, s.scheme].filter(Boolean).join(' · ')}</span>
              <RichText text={s.description} />
            </div>
          ))}
          {spec.servers?.map((s) => (
            <div key={s.url} className="mono small">
              {s.url} {s.description && <span className="muted">— {s.description}</span>}
            </div>
          ))}
        </section>
      )}
      <h2>{t('docs.endpoints')}</h2>
      {[...byTag.entries()].map(([tag, list]) => (
        <section key={tag || '_'} className="stack">
          {tag && <h3 className="docs-tag">{tag}</h3>}
          {list.map(({ path, method, op, shared }) => (
            <OperationCard
              key={`${method} ${path}`}
              path={path}
              method={method}
              op={op}
              params={[...shared, ...(op.parameters ?? [])].map(resolve)}
              auth={securityLabel(op.security ?? spec.security, t('docs.noAuth'))}
            />
          ))}
        </section>
      ))}
    </>
  );
}

function OperationCard({ path, method, op, params, auth }: { path: string; method: string; op: Operation; params: Param[]; auth: string }) {
  const { t } = useI18n();
  const body = op.requestBody;
  const bodySchema = body?.content ? Object.values(body.content)[0]?.schema : undefined;
  return (
    <article className="card stack docs-op" id={`${method}-${path}`}>
      <div className="row wrap docs-op-head">
        <span className={`docs-method m-${method}`}>{method.toUpperCase()}</span>
        <code className="docs-path">{path}</code>
        {auth && <span className="tag">{auth}</span>}
      </div>
      {op.summary && <strong>{op.summary}</strong>}
      <div className="docs-text">
        <RichText text={op.description} />
      </div>
      {params.length > 0 && (
        <Block title={t('docs.parameters')}>
          <table className="table">
            <tbody>
              {params.map((p, i) => (
                <tr key={`${p.in}-${p.name}-${i}`}>
                  <td className="mono">
                    {p.name}
                    {p.required && <span className="docs-req"> *</span>}
                  </td>
                  <td className="muted small">{p.in}</td>
                  <td className="mono small">{schemaLabel(p.schema)}</td>
                  <td className="small">{inline(p.description ?? '')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Block>
      )}
      {body && (
        <Block title={t('docs.body')}>
          <div className="small">
            {bodySchema && <code>{schemaLabel(bodySchema)}</code>} {body.required && <span className="docs-req">{t('docs.required')}</span>}
          </div>
          <div className="docs-text">
            <RichText text={body.description} />
          </div>
        </Block>
      )}
      {op.responses && (
        <Block title={t('docs.responses')}>
          <table className="table">
            <tbody>
              {Object.entries(op.responses).map(([code, r]) => {
                const schema = r.content ? Object.values(r.content)[0]?.schema : undefined;
                return (
                  <tr key={code}>
                    <td className={`mono docs-code c-${code[0]}`}>{code}</td>
                    <td className="mono small">{schemaLabel(schema)}</td>
                    <td className="small">{inline(r.description ?? '')}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Block>
      )}
    </article>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="docs-block">
      <div className="field-label">{title}</div>
      {children}
    </div>
  );
}
