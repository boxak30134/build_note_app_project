import { useCallback, useEffect, useRef } from 'react';

export interface InkGestureLockOptions {
  /** S-Pen 전용 팜 리젝션 모드 (기본값: true — touch 입력 차단) */
  penOnly?: boolean;
  /** 잠금 상태 전이 시 상위 뷰포트의 스크롤/줌 잠금을 토글하기 위한 콜백 */
  onDrawingLockChange?: (isLocked: boolean) => void;
}

export interface PointerLockEventLike {
  pointerId: number;
  pointerType: string;
}

export interface WheelLockEventLike {
  preventDefault(): void;
  stopPropagation(): void;
}

function isSupportedPointerType(pointerType: string, penOnly: boolean): boolean {
  if (penOnly && pointerType === 'touch') return false;
  return (
    pointerType === 'pen' ||
    pointerType === 'eraser' ||
    pointerType === 'mouse' ||
    pointerType === 'touch'
  );
}

function safeReleasePointerCapture(target: Element | null | undefined, pointerId: number): void {
  if (!target) return;
  try {
    if (typeof target.hasPointerCapture === 'function' && target.hasPointerCapture(pointerId)) {
      target.releasePointerCapture(pointerId);
    }
  } catch {
    // 합성 이벤트·테스트 환경에서의 포인터 캡처 예외 무시
  }
}

/**
 * Excalidraw 방식 activePointerIdRef 기반 단일 포인터 제스처 잠금 훅.
 * - pointerdown 시 최초 pointerId만 잠그고 release까지 추가 터치·타 포인터·wheel 줌/스크롤을 차단한다.
 * - 모든 상태를 Ref로 관리하여 필기 중 React 리렌더링을 0회로 유지한다.
 */
export function useInkGestureLock({
  penOnly = true,
  onDrawingLockChange,
}: InkGestureLockOptions = {}) {
  const activePointerIdRef = useRef<number | null>(null);
  const penOnlyRef = useRef(penOnly);
  penOnlyRef.current = penOnly;

  const onLockChangeRef = useRef(onDrawingLockChange);
  onLockChangeRef.current = onDrawingLockChange;

  const notifyLock = useCallback((locked: boolean) => {
    onLockChangeRef.current?.(locked);
  }, []);

  const tryAcquireLock = useCallback(
    (e: PointerLockEventLike, captureTarget?: Element | null): boolean => {
      if (activePointerIdRef.current !== null) return false;
      if (!isSupportedPointerType(e.pointerType, penOnlyRef.current)) return false;

      activePointerIdRef.current = e.pointerId;
      try {
        captureTarget?.setPointerCapture?.(e.pointerId);
      } catch {
        // 합성 이벤트·테스트 환경 무시
      }
      notifyLock(true);
      return true;
    },
    [notifyLock],
  );

  const isLockedPointer = useCallback((pointerId: number): boolean => {
    return activePointerIdRef.current === pointerId;
  }, []);

  const isLocked = useCallback((): boolean => {
    return activePointerIdRef.current !== null;
  }, []);

  const releaseLock = useCallback(
    (pointerId: number, captureTarget?: Element | null): boolean => {
      if (activePointerIdRef.current !== pointerId) return false;
      safeReleasePointerCapture(captureTarget, pointerId);
      activePointerIdRef.current = null;
      notifyLock(false);
      return true;
    },
    [notifyLock],
  );

  const forceReleaseLock = useCallback(
    (captureTarget?: Element | null): void => {
      const pid = activePointerIdRef.current;
      if (pid === null) return;
      safeReleasePointerCapture(captureTarget, pid);
      activePointerIdRef.current = null;
      notifyLock(false);
    },
    [notifyLock],
  );

  const guardWheelDuringLock = useCallback((e: WheelLockEventLike): boolean => {
    if (activePointerIdRef.current === null) return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  }, []);

  useEffect(() => {
    return () => {
      if (activePointerIdRef.current !== null) {
        activePointerIdRef.current = null;
        onLockChangeRef.current?.(false);
      }
    };
  }, []);

  return {
    activePointerIdRef,
    tryAcquireLock,
    isLockedPointer,
    isLocked,
    releaseLock,
    forceReleaseLock,
    guardWheelDuringLock,
  };
}
