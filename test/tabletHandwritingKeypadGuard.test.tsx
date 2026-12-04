// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { NoteSession } from '../src/session/NoteSession';
import { useSettings } from '../src/store/settingsStore';
import { emptyNote } from '../src/storage/db';

vi.mock('../src/search/searchClient', () => ({
  indexNote: vi.fn(),
  unindexNote: vi.fn(),
  searchRelated: vi.fn().mockResolvedValue([]),
}));

describe('태블릿 손필기 중 가상 키패드 팝업 및 맨 밑 강제 스크롤 방지', () => {
  let session: NoteSession | null = null;

  beforeEach(() => {
    vi.restoreAllMocks();
    useSettings.setState({ tool: 'pencil' });
  });

  afterEach(() => {
    session?.destroy();
    session = null;
  });

  it('1. 손필기 모드(pencil)에서는 에디터가 contenteditable="false", inputMode="none", tabIndex=-1로 초기화되어 키패드가 뜨지 않는다', () => {
    session = new NoteSession(emptyNote({ id: 'note-keypad-1', content: '<p>손필기 노트</p>' }));

    expect(session.editor.isEditable).toBe(false);
    const dom = session.editor.view.dom;
    expect(dom.getAttribute('contenteditable')).toBe('false');
    expect(dom.inputMode).toBe('none');
    expect(dom.tabIndex).toBe(-1);
  });

  it('2. 손필기 모드 중 .ProseMirror에 focus, keydown, beforeinput, compositionstart가 유입되어도 모두 차단되고 문서/스크롤이 변하지 않는다', () => {
    session = new NoteSession(emptyNote({ id: 'note-keypad-2', content: '<p>기존 본문</p>' }));
    const dom = session.editor.view.dom;
    const beforeHtml = session.editor.getHTML();

    const focusEv = new Event('focus', { bubbles: false, cancelable: true });
    const keyEv = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
    const inputEv = new Event('beforeinput', { bubbles: true, cancelable: true });
    const compEv = new Event('compositionstart', { bubbles: true, cancelable: true });

    dom.dispatchEvent(focusEv);
    dom.dispatchEvent(keyEv);
    dom.dispatchEvent(inputEv);
    dom.dispatchEvent(compEv);

    expect(focusEv.defaultPrevented).toBe(true);
    expect(keyEv.defaultPrevented).toBe(true);
    expect(inputEv.defaultPrevented).toBe(true);
    expect(compEv.defaultPrevented).toBe(true);
    expect(session.editor.getHTML()).toBe(beforeHtml);
    expect(document.activeElement).not.toBe(dom);
  });

  it('3. 텍스트 모드(none)로 전환 시 editable=true, inputMode="text", tabIndex=0으로 복원되고, readOnly=true면 false를 유지한다', () => {
    session = new NoteSession(emptyNote({ id: 'note-keypad-3', content: '<p>모드 전환 테스트</p>' }));
    expect(session.editor.isEditable).toBe(false);

    useSettings.setState({ tool: 'none' });
    session.syncEditorEditability(false);
    expect(session.editor.isEditable).toBe(true);
    expect(session.editor.view.dom.getAttribute('contenteditable')).toBe('true');
    expect(session.editor.view.dom.inputMode).toBe('text');
    expect(session.editor.view.dom.tabIndex).toBe(0);

    // 읽기 전용일 때는 텍스트 모드여도 편집 불가 유지
    session.syncEditorEditability(true);
    expect(session.editor.isEditable).toBe(false);
    expect(session.editor.view.dom.inputMode).toBe('none');
  });

  it('4. 손필기 모드(editable=false)에서도 + 메뉴 표 삽입 및 프로그래밍적 트랜잭션과 Undo/Redo는 정상 동작한다', () => {
    session = new NoteSession(emptyNote({ id: 'note-keypad-4', content: '<p>본문</p>' }));
    expect(session.editor.isEditable).toBe(false);

    session.insertTable();
    expect(session.editor.getHTML()).toContain('<table');

    session.undo();
    expect(session.editor.getHTML()).not.toContain('<table');

    session.redo();
    expect(session.editor.getHTML()).toContain('<table');
  });
});
