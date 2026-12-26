// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MathRecognizerSettingsSection } from './MathRecognizerSettingsSection';
import { loadMathEngineConfig, MATH_ENGINE_STORAGE_KEY } from '../../lib/math/myscriptRecognizer';

describe('MathRecognizerSettingsSection (BYOK 수식 인식 엔진 설정 UI)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('1. 엔진 선택 및 Application/HMAC Key 입력값이 브라우저 localStorage에만 저장된다', () => {
    render(<MathRecognizerSettingsSection />);

    fireEvent.click(screen.getByTestId('math-engine-myscript'));
    fireEvent.change(screen.getByTestId('myscript-app-key-input'), {
      target: { value: 'test-app-key' },
    });
    fireEvent.change(screen.getByTestId('myscript-hmac-key-input'), {
      target: { value: 'test-hmac-key' },
    });

    const saved = loadMathEngineConfig();
    expect(saved).toEqual({
      engine: 'myscript',
      appKey: 'test-app-key',
      hmacKey: 'test-hmac-key',
    });
    expect(localStorage.getItem(MATH_ENGINE_STORAGE_KEY)).toContain('test-app-key');
  });

  it('2. [연결 테스트] 버튼 클릭 시 샘플 획을 전송하고 반환된 LaTeX 결과를 표시한다', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('1 + 1', { status: 200, headers: { 'Content-Type': 'application/x-latex' } }),
    );

    render(<MathRecognizerSettingsSection />);
    fireEvent.click(screen.getByTestId('math-engine-myscript'));
    fireEvent.change(screen.getByTestId('myscript-app-key-input'), {
      target: { value: 'app-key-ok' },
    });
    fireEvent.change(screen.getByTestId('myscript-hmac-key-input'), {
      target: { value: 'hmac-key-ok' },
    });

    fireEvent.click(screen.getByTestId('myscript-test-btn'));

    const status = await screen.findByTestId('myscript-test-result');
    await waitFor(() => {
      expect(status.textContent).toContain('연결 성공');
      expect(status.textContent).toContain('$ 1 + 1 $');
    });
  });
});
