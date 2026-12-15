import React from 'react';
import { Books, CaretLeft, CaretRight, MagnifyingGlass, Palette, Shuffle, SidebarSimple, SquaresFour } from '@phosphor-icons/react';
import { useStudio } from '../store';
import { buildLibrary, GROUP_CHIP, GROUP_ORDER } from '../library';
import { BrandMark } from './TopBar';
import { cx } from '../ui/primitives';

type NavId = 'library' | 'scenarios' | 'design-system';

export function Sidebar() {
  const components = useStudio((s) => s.components);
  const scenarios = useStudio((s) => s.scenarios);
  const view = useStudio((s) => s.view);
  const editorReturnView = useStudio((s) => s.editorReturnView);
  const libraryQuery = useStudio((s) => s.libraryQuery);
  const librarySection = useStudio((s) => s.librarySection);
  const index = useStudio((s) => s.index);
  const session = useStudio((s) => s.session);
  const componentName = useStudio((s) => s.componentName);
  const scenarioId = useStudio((s) => s.scenarioId);
  const setView = useStudio((s) => s.setView);
  const openRandomComponent = useStudio((s) => s.openRandomComponent);
  const updateLibrary = useStudio((s) => s.updateLibrary);
  const [collapsed, setCollapsed] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);

  const all = React.useMemo(() => buildLibrary(components), [components]);
  const counts = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of all) map.set(entry.group, (map.get(entry.group) ?? 0) + 1);
    return map;
  }, [all]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCollapsed(false);
        window.setTimeout(() => searchRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeNav: NavId = view === 'editor' ? (editorReturnView === 'scenarios' && !componentName ? 'scenarios' : componentName ? 'library' : editorReturnView) : view;
  const editing = Boolean(session && (componentName || scenarioId));
  const editingLabel = componentName ?? scenarios.find((s) => s.id === scenarioId)?.title ?? 'Editor';
  const edits = session?.totalEdits ?? 0;

  const navItems: Array<{ id: NavId; label: string; icon: React.ReactNode; count?: number }> = [
    { id: 'library', label: 'Library', icon: <SquaresFour size={16} />, count: all.length },
    { id: 'scenarios', label: 'Scenarios', icon: <Books size={16} />, count: scenarios.length },
    { id: 'design-system', label: 'Design system', icon: <Palette size={16} /> },
  ];

  const onSearch = (value: string) => {
    if (view !== 'library') setView('library');
    updateLibrary({ libraryQuery: value, libraryLimit: 24 });
  };

  const openCategory = (group: string) => {
    updateLibrary({ librarySection: group, libraryLimit: 24 });
    if (view !== 'library') setView('library');
  };

  const returnToEditor = () => useStudio.setState({ view: 'editor', layersOpen: false, changesOpen: false });

  if (collapsed) {
    return (
      <aside className="flex w-[64px] shrink-0 flex-col items-center border-r border-studio-border bg-studio-bg py-3" aria-label="Primary navigation">
        <button type="button" title="Expand sidebar" aria-label="Expand sidebar" onClick={() => setCollapsed(false)} className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg hover:bg-studio-panel">
          <BrandMark />
        </button>
        <button type="button" title="Search (Ctrl+K)" aria-label="Search components" onClick={() => { setCollapsed(false); window.setTimeout(() => searchRef.current?.focus(), 0); }} className="mb-2 flex h-9 w-9 items-center justify-center rounded-lg text-studio-muted hover:bg-studio-panel hover:text-studio-text">
          <MagnifyingGlass size={16} />
        </button>
        <nav className="flex w-full flex-col items-center gap-1 px-2">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              title={item.label}
              aria-label={item.label}
              onClick={() => setView(item.id)}
              className={cx('flex h-9 w-9 items-center justify-center rounded-lg transition-colors', activeNav === item.id ? 'bg-studio-raised text-studio-text' : 'text-studio-muted hover:bg-studio-panel hover:text-studio-text')}
            >
              {item.icon}
            </button>
          ))}
          <button
            type="button"
            title="Open a random component"
            aria-label="Random component"
            onClick={openRandomComponent}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-studio-muted transition-colors hover:bg-studio-panel hover:text-studio-text"
          >
            <Shuffle size={16} />
          </button>
        </nav>
        <div className="mt-auto flex flex-col items-center gap-2">
          {editing ? (
            <button type="button" title={`Return to editor: ${editingLabel}`} aria-label="Return to editor" onClick={returnToEditor} className="relative flex h-9 w-9 items-center justify-center rounded-lg border border-studio-border bg-studio-panel text-studio-accent hover:bg-studio-raised">
              <CaretRight size={15} />
              {edits > 0 ? <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-studio-accent px-1 text-[9px] font-semibold text-[#0a1300]">{edits}</span> : null}
            </button>
          ) : null}
          <button type="button" title="Expand sidebar" aria-label="Expand sidebar" onClick={() => setCollapsed(false)} className="flex h-8 w-8 items-center justify-center rounded-lg text-studio-dim hover:bg-studio-panel hover:text-studio-text">
            <CaretRight size={14} />
          </button>
        </div>
      </aside>
    );
  }

  return (
    <aside className="flex w-[248px] shrink-0 flex-col border-r border-studio-border bg-studio-bg" aria-label="Primary navigation">
      <div className="flex h-14 shrink-0 items-center gap-2 px-3">
        <BrandMark />
        <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-studio-text" title="Eclipse Component Studio">Eclipse Studio</span>
        <button type="button" title="Collapse sidebar" aria-label="Collapse sidebar" onClick={() => setCollapsed(true)} className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-studio-dim transition-colors hover:bg-studio-panel hover:text-studio-text">
          <SidebarSimple size={16} />
        </button>
      </div>

      <div className="px-3 pb-2">
        <div className="flex h-9 items-center gap-2 rounded-lg border border-studio-border-soft bg-studio-panel px-2.5 transition-colors focus-within:border-studio-accent/50">
          <MagnifyingGlass size={14} className="shrink-0 text-studio-dim" />
          <input
            ref={searchRef}
            id="ecs-library-search"
            value={libraryQuery}
            onChange={(event) => onSearch(event.target.value)}
            placeholder="Search components"
            aria-label="Search components"
            className="min-w-0 flex-1 bg-transparent text-[11.5px] text-studio-text outline-none placeholder:text-studio-dim"
          />
          {libraryQuery ? (
            <button type="button" onClick={() => onSearch('')} className="text-[10px] text-studio-dim hover:text-studio-text">Clear</button>
          ) : (
            <kbd className="shrink-0 rounded border border-studio-border bg-studio-bg px-1 py-0.5 font-mono-ui text-[9.5px] text-studio-dim">Ctrl K</kbd>
          )}
        </div>
      </div>

      <nav className="px-2" aria-label="Views">
        {navItems.map((item) => {
          const active = activeNav === item.id;
          return (
            <button
              key={item.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => setView(item.id)}
              className={cx(
                'flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[12px] font-medium transition-colors',
                active ? 'bg-studio-raised text-studio-text' : 'text-studio-muted hover:bg-studio-panel hover:text-studio-text',
              )}
            >
              <span className={cx('flex w-4 shrink-0 items-center justify-center', active ? 'text-studio-text' : 'text-studio-dim')}>{item.icon}</span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {item.count != null ? <span className="shrink-0 font-mono-ui text-[10px] tabular-nums text-studio-dim">{item.count}</span> : null}
            </button>
          );
        })}
        <button
          type="button"
          onClick={openRandomComponent}
          title="Open a random Eclipse component in the editor"
          className="flex h-9 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[12px] font-medium text-studio-muted transition-colors hover:bg-studio-panel hover:text-studio-text"
        >
          <span className="flex w-4 shrink-0 items-center justify-center text-studio-dim"><Shuffle size={16} /></span>
          <span className="min-w-0 flex-1 truncate">Random</span>
          <span className="shrink-0 font-mono-ui text-[9px] text-studio-dim">surprise</span>
        </button>
      </nav>

      <div className="my-3 h-px bg-studio-border-soft" />

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        <p className="px-2.5 pb-1.5 text-[10px] font-medium text-studio-dim">Categories</p>
        <button
          type="button"
          onClick={() => openCategory('All')}
          className={cx('flex h-8 w-full items-center justify-between rounded-lg px-2.5 text-left text-[11.5px] transition-colors', view === 'library' && librarySection === 'All' ? 'bg-studio-panel text-studio-text' : 'text-studio-muted hover:bg-studio-panel hover:text-studio-text')}
        >
          <span>All components</span>
          <span className="font-mono-ui text-[10px] tabular-nums text-studio-dim">{all.length}</span>
        </button>
        {GROUP_ORDER.filter((group) => counts.get(group)).map((group) => {
          const active = view === 'library' && librarySection === group;
          return (
            <button
              key={group}
              type="button"
              onClick={() => openCategory(group)}
              className={cx('flex h-8 w-full items-center justify-between gap-2 rounded-lg px-2.5 text-left text-[11.5px] transition-colors', active ? 'bg-studio-panel text-studio-text' : 'text-studio-muted hover:bg-studio-panel hover:text-studio-text')}
            >
              <span className="truncate">{GROUP_CHIP[group] ?? group}</span>
              <span className="shrink-0 font-mono-ui text-[10px] tabular-nums text-studio-dim">{counts.get(group)}</span>
            </button>
          );
        })}
      </div>

      {editing ? (
        <div className="mx-3 mb-2 rounded-lg border border-studio-border bg-studio-panel p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate text-[10px] font-medium text-studio-dim">Editing</span>
            {edits > 0 ? <span className="font-mono-ui text-[10px] text-studio-accent">{edits} edit{edits === 1 ? '' : 's'}</span> : null}
          </div>
          <div className="mt-0.5 truncate text-[11.5px] font-medium text-studio-text">{editingLabel}</div>
          <button type="button" onClick={returnToEditor} className="mt-2 inline-flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-studio-border bg-studio-bg text-[11px] font-medium text-studio-text transition-colors hover:border-studio-accent/30 hover:bg-studio-raised">
            Return to editor
            <CaretRight size={11} />
          </button>
        </div>
      ) : null}

      <div className="flex shrink-0 items-center gap-2 border-t border-studio-border-soft px-3.5 py-3">
        <span className="h-1.5 w-1.5 rounded-full bg-studio-accent" />
        <div className="min-w-0 flex-1">
          <p className="text-[10.5px] font-medium text-studio-muted">Read-only checkout</p>
          <p className="truncate font-mono-ui text-[9.5px] text-studio-dim">{index ? `${index.baseRevision} · ${index.tsxFiles} TSX` : 'No project'}</p>
        </div>
        <CaretLeft size={12} className="text-studio-dim" />
      </div>
    </aside>
  );
}
