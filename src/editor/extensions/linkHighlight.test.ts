// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { OfflineDocumentLinker } from '../../services/offlineDocumentLinker';
import { LinkHighlight, linkHighlightKey, setLinkHighlight, clearLinkHighlight } from './linkHighlight';
import { useTabs } from '../../store/tabsStore';

describe('REQ_wikilink_target_sentence_highlight: 링크 추천 문장 하이라이트 및 무결성 검증', () => {
  beforeEach(() => {
    useTabs.setState({
      openDocTabs: [],
      activeTabId: null,
      splitOpen: false,
      secondaryTabId: null,
      focusedPane: 'primary',
      splitRatio: 0.5,
      pendingScroll: {},
      pendingLinkHighlight: {},
    });
  });

  it('1. OfflineDocumentLinker.recommendBySelection이 대상 문서에서 가장 유사한 문장(matchedSentence)을 추출한다', () => {
    const linker = new OfflineDocumentLinker();
    linker.upsertDocument({
      id: 'target-doc',
      title: '미적분학 정리',
      content:
        '이 문서는 수학의 기초를 다룬다.\n볼차노-바이어슈트라스 정리에 따르면 유계인 실수열은 수렴하는 부분수열을 반드시 가진다.\n다음 장에서는 급수를 살펴본다.',
      updatedAt: Date.now(),
    });

    const recs = linker.recommendBySelection('유계인 실수열이 수렴하는 부분수열을 가진다', 'source-doc');
    expect(recs.length).toBeGreaterThan(0);
    expect(recs[0].docId).toBe('target-doc');
    expect(recs[0].matchedSentence).toContain('유계인 실수열은 수렴하는 부분수열을 반드시 가진다');
  });

  it('2. LinkHighlight는 문서 내용(JSON)과 Undo 히스토리를 변경하지 않고 인라인 데코레이션만 적용/해제한다', () => {
    let updateCount = 0;
    const editor = new Editor({
      extensions: [StarterKit, LinkHighlight],
      content: {
        type: 'doc',
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: '첫 번째 문단입니다.' }],
          },
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: '볼차노-바이어슈트라스 정리에 따르면 ' },
              { type: 'text', marks: [{ type: 'bold' }], text: '유계인 실수열' },
              { type: 'text', text: '은 수렴하는 부분수열을 반드시 가진다.' },
            ],
          },
        ],
      },
      onUpdate: () => {
        updateCount += 1;
      },
    });

    const beforeJson = JSON.stringify(editor.getJSON());

    setLinkHighlight(editor, {
      query: '유계인 실수열은 수렴하는 부분수열을 반드시 가진다',
    });

    expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);
    expect(updateCount).toBe(0);
    expect(editor.can().undo()).toBe(false);

    const decoSet = linkHighlightKey.getState(editor.state);
    const decos = decoSet?.find() ?? [];
    expect(decos.length).toBe(1);

    const highlightedEls = editor.view.dom.querySelectorAll('.wiki-link-target-highlight');
    expect(highlightedEls.length).toBeGreaterThan(0);
    const combinedText = Array.from(highlightedEls)
      .map((el) => el.textContent)
      .join('');
    expect(combinedText).toContain('유계인 실수열은 수렴하는 부분수열을 반드시 가진다');

    clearLinkHighlight(editor);
    const clearedDecos = linkHighlightKey.getState(editor.state)?.find() ?? [];
    expect(clearedDecos.length).toBe(0);
    expect(JSON.stringify(editor.getJSON())).toBe(beforeJson);

    editor.destroy();
  });

  it('3. tabsStore.openTab은 링크 진입 시에만 pendingLinkHighlight를 설정하고 일반 열기 시에는 초기화한다', () => {
    useTabs.getState().openTab('doc-2', undefined, '핵심 추천 문장입니다');
    expect(useTabs.getState().pendingLinkHighlight['doc-2']).toEqual({
      blockId: null,
      query: '핵심 추천 문장입니다',
    });

    const consumed = useTabs.getState().consumeLinkHighlight('doc-2');
    expect(consumed?.query).toBe('핵심 추천 문장입니다');
    expect(useTabs.getState().pendingLinkHighlight['doc-2']).toBeUndefined();

    // 일반 열기 시에는 하이라이트가 설정되지 않고 기존 잔여 상태도 비워진다
    useTabs.getState().openTab('doc-2', undefined, '잔여 쿼리');
    useTabs.getState().openTab('doc-2');
    expect(useTabs.getState().pendingLinkHighlight['doc-2']).toBeUndefined();
  });
});
