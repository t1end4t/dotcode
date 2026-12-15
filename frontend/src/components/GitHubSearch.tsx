import React, { useEffect, useRef, useState } from 'react';
import { Github, Loader2, Paperclip, Search, Star } from 'lucide-react';
import type { ManageableItem } from '../data/items';
import { readApiJson } from '../useCatalog';

export const repoKey = (url: string) => url.toLowerCase().replace(/\/$/, '').replace(/\.git$/, '');
const repoDragType = 'application/x-dotcode-repository';

export function repoDrag(githubUrl: string) {
  return { draggable: true, onDragStart: (event: React.DragEvent) => {
    event.dataTransfer.effectAllowed = 'copy';
    event.dataTransfer.setData(repoDragType, githubUrl);
  } };
}

export function AttachRepoButton({ repo, onClick }: { repo: string; onClick: () => void }) {
  return <button type="button" className="text-button" aria-label={`Attach ${repo} to chat`} onClick={onClick}><Paperclip size={14} aria-hidden="true" />Attach to chat</button>;
}

export function repoDrop(onAttach: (githubUrl: string) => void) {
  return {
    onDragOver(event: React.DragEvent) {
      if (!event.dataTransfer.types.includes(repoDragType)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    },
    onDrop(event: React.DragEvent) {
      if (!event.dataTransfer.types.includes(repoDragType)) return;
      event.preventDefault();
      event.stopPropagation();
      onAttach(event.dataTransfer.getData(repoDragType));
    },
  };
}

type RepositoryResult = Pick<ManageableItem, 'repo' | 'githubUrl' | 'description' | 'primaryLanguage' | 'iconUrl' | 'stars' | 'latestReleaseAt' | 'detection'>;
type LibraryResults = { items: ManageableItem[]; adding: string; onAdd: (item: RepositoryResult, refresh?: ManageableItem['detection']) => void; onAttach: (githubUrl: string) => void; onSelect?: never };
type LibrarySearch = Pick<LibraryResults, 'items' | 'onAttach' | 'onSelect'> & { onCatalogChanged: (added: boolean) => Promise<void> };
export type RepositoryPicker = { onSelect: (githubUrl: string) => void; initialQuery: string; sampleSearch?: (query: string) => RepositoryResult[] };

export function GitHubResults({ results, ...props }: { results: RepositoryResult[] } & (LibraryResults | Pick<RepositoryPicker, 'onSelect'>)) {
  if (!results.length) return <div role="status" className="discovery-message"><Search size={25} /><h3>No repositories found</h3><p>Try another keyword or repository URL.</p></div>;
  return <div aria-label="GitHub results">
    {results.map(item => {
      const saved = props.onSelect ? undefined : props.items.find(card => repoKey(card.githubUrl) === repoKey(item.githubUrl));
      const detection = item.detection;
      const previous = saved?.detection;
      const canRefresh = saved && detection?.source === 'github-detector' && detection.commit && !detection.error &&
        (previous?.source !== detection.source || previous.error || previous.commit !== detection.commit ||
          previous.badges.join() !== detection.badges.join() || JSON.stringify(previous.skillPaths) !== JSON.stringify(detection.skillPaths) ||
          JSON.stringify(previous.subagents) !== JSON.stringify(detection.subagents) || JSON.stringify(previous.plugins) !== JSON.stringify(detection.plugins) ||
          detection.nixpkgsCli !== undefined && Boolean(previous.nixpkgsCli) !== detection.nixpkgsCli);
      return <article key={item.githubUrl} className="discovery-result" aria-label={item.repo} {...repoDrag(item.githubUrl)}>
        <span className="owner-avatar">{item.iconUrl ? <img src={item.iconUrl} width="32" height="32" alt="" /> : <Github size={26} />}</span>
        <div className="discovery-result-body">
          <h3><a href={item.githubUrl} target="_blank" rel="noreferrer">{item.repo}</a></h3>
          <p>{item.description || 'No description provided.'}</p>
          <div className="discovery-meta">
            <span><Star size={12} />{(item.stars ?? 0).toLocaleString('en-US')} stars</span><span>{item.primaryLanguage}</span>
            <span>Latest release: {item.latestReleaseAt ? <time dateTime={item.latestReleaseAt}>{item.latestReleaseAt.slice(0, 10)}</time> :
              item.latestReleaseAt === null ? 'No releases' : 'Unavailable'}</span>
            {item.detection?.badges.map(badge => <span key={badge} className="kind-label" title="Detector suggestion">{badge}</span>)}
          </div>
          {item.detection?.error && <p className="discovery-detection-error">Detection unavailable: {item.detection.error}</p>}
        </div>
        <div className="discovery-result-controls">{props.onSelect ?
          <button type="button" className="button" aria-label={`Use ${item.repo} for migration`} onClick={() => props.onSelect(item.githubUrl)}>Use repository</button> : <>
          {canRefresh && <span className="library-badge">In Library</span>}<button type="button" className={saved && !canRefresh ? 'button library-badge' : 'button'}
            aria-label={canRefresh ? `Refresh detection for ${item.repo}` : saved ? `${item.repo} is in Library` : `Add ${item.repo} to Library`}
            disabled={Boolean(props.adding) || Boolean(saved && !canRefresh)} onClick={() => props.onAdd(item, canRefresh ? detection : undefined)}>
            {props.adding === item.githubUrl ? 'Saving…' : canRefresh ? 'Refresh detection' : saved ? 'In Library' : 'Add'}
          </button><AttachRepoButton repo={item.repo} onClick={() => props.onAttach(item.githubUrl)} />
        </>}</div>
      </article>;
    })}
  </div>;
}

export function GitHubSearch(props: LibrarySearch | RepositoryPicker) {
  const picker = props.onSelect ? props : undefined;
  const [query, setQuery] = useState(picker?.initialQuery ?? '');
  const [results, setResults] = useState<RepositoryResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [adding, setAdding] = useState('');
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const search = async (event: React.FormEvent) => {
    event.preventDefault();
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    setSearching(true); setResults(null); setError(''); setWarning('');
    try {
      const data = picker?.sampleSearch ? { results: picker.sampleSearch(query) }
        : await readApiJson(await fetch(`/api/installer/search?q=${encodeURIComponent(query.trim())}`, { signal: request.signal }));
      if (!request.signal.aborted) { setResults(data.results); setWarning(data.warning ?? ''); }
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : 'GitHub search failed.');
    } finally { if (!request.signal.aborted) setSearching(false); }
  };
  const add = async (item: RepositoryResult, refreshDetection?: ManageableItem['detection']) => {
    if (props.onSelect || adding) return;
    setAdding(item.githubUrl); setError('');
    try {
      await readApiJson(await fetch('/api/catalog/cards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        githubUrl: item.githubUrl, refreshDetection,
      }) }));
      await props.onCatalogChanged(!refreshDetection);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save the Card.'); }
    finally { setAdding(''); }
  };
  return <section aria-label={picker ? 'Find a replacement repository' : 'Add from GitHub'} className="connected-discovery">
    <form onSubmit={event => void search(event)} className="discovery-search" aria-busy={searching}>
      <label className="discovery-query">
        <Search aria-hidden="true" size={17} />
        <input autoFocus type="search" aria-label="Search GitHub" maxLength={256} value={query} disabled={Boolean(adding)}
          onChange={event => { controller.current?.abort(); setQuery(event.target.value); setSearching(false); setResults(null); setError(''); setWarning(''); }}
          placeholder="Search GitHub: keyword or https://github.com/owner/repo" />
      </label>
      <button type="submit" className="button primary" disabled={!query.trim() || searching || Boolean(adding)}>{searching ? 'Searching…' : 'Search'}</button>
    </form>
    <p className="discovery-help">{picker?.sampleSearch ? 'Sample GitHub catalog. ' : ''}{picker ? 'Choose a repository to review the migration.' : 'Search by keyword or GitHub URL. Adding a Card does not install it.'}</p>
    {warning && <p role="status" className="discovery-help">{warning}</p>}
    <div className="discovery-results" aria-busy={searching || Boolean(adding)}>
      {error && <div className="discovery-message search-error"><p role="alert">{error}</p></div>}
      {searching && <div role="status" className="discovery-message"><Loader2 size={24} className="spinner" /><p>Searching GitHub and detecting repository capabilities…</p></div>}
      {results ? <GitHubResults results={results} {...(props.onSelect ? { onSelect: props.onSelect } : { items: props.items, adding, onAdd: add, onAttach: props.onAttach })} /> :
        !picker && !error && !searching && <div className="discovery-message"><Github size={30} /><h3>What would you like to add?</h3><p>Try a name, a topic or a tool you already use.</p></div>}
    </div>
  </section>;
}
