import { Canvas } from './Canvas';
import { Inspector } from './Inspector';
import { LayersPanel } from './LayersPanel';
import { TopBar } from './TopBar';
import { useStudio } from '../store';

export function EditorView() {
  const layersOpen = useStudio((s) => s.layersOpen);
  const setLayersOpen = useStudio((s) => s.setLayersOpen);
  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <TopBar />
      <div className="flex min-h-0 flex-1">
        <Canvas />
        <Inspector />
      </div>
      {layersOpen ? (
        <>
          <button type="button" aria-label="Close layers" onClick={() => setLayersOpen(false)} className="absolute inset-x-0 bottom-0 top-[54px] z-20 cursor-default bg-black/25" />
          <div className="studio-popover ecs-fade-up absolute left-4 top-[64px] z-30 flex max-h-[min(560px,calc(100%-84px))] w-[340px] max-w-[calc(100%-32px)] flex-col overflow-hidden rounded-xl">
            <LayersPanel onClose={() => setLayersOpen(false)} />
          </div>
        </>
      ) : null}
    </div>
  );
}
