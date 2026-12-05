import type { NoteSession } from '../../session/NoteSession';
import { InkCanvas } from '../../canvas/InkCanvas';

interface DualInkCanvasProps {
  session: NoteSession;
  viewportRef: React.RefObject<HTMLDivElement | null>;
  active: boolean;
}

/**
 * 드로잉 전용 모드('drawing') 전용 전체 페이지 저지연 2-Layer S-Pen 캔버스.
 * Active Wet 레이어에 desynchronized: true 컨텍스트 옵션을 활성화하고,
 * 기존 InkCanvas의 가상화 청크·240Hz coalesced 보간·제스처 격리 파이프라인을 그대로 활용한다.
 */
export function DualInkCanvas({ session, viewportRef, active }: DualInkCanvasProps) {
  return (
    <div data-testid="dual-ink-canvas" className="dual-ink-canvas pointer-events-none contents">
      <InkCanvas
        session={session}
        viewportRef={viewportRef}
        active={active}
        useDesynchronizedWet={true}
      />
    </div>
  );
}
