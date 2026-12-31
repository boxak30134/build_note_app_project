// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import { buildExtensions, markdownToJson, jsonToMarkdown, normalizeMarkdownListItems } from './index';
import { ASSIGN_IDS_META } from './blockId';

describe('마크다운 직렬화 (위키링크·수식·표)', () => {
  it('위키링크/인라인 수식/블록 수식 왕복', () => {
    const md = '# 제목\n\n본문 [[note-1#b123|인지부하]] 와 $a^2+b^2$ 수식\n\n$$\nE=mc^2\n$$';
    const json = markdownToJson(md) as { content: Array<{ type: string; content?: Array<{ type: string; attrs?: Record<string, unknown> }> }> };
    const para = json.content[1];
    const types = para.content!.map((n) => n.type);
    expect(types).toContain('wikiLink');
    expect(types).toContain('inlineMath');
    const link = para.content!.find((n) => n.type === 'wikiLink')!;
    expect(link.attrs).toMatchObject({ targetDocId: 'note-1', targetBlockId: 'b123', label: '인지부하' });
    expect(json.content[2].type).toBe('blockMath');

    const out = jsonToMarkdown(json);
    expect(out).toContain('[[note-1#b123|인지부하]]');
    expect(out).toContain('$a^2+b^2$');
    expect(out).toContain('$$\nE=mc^2\n$$');
  });

  it('외부 Obsidian 스타일 [[제목]] 파싱', () => {
    const json = markdownToJson('참고: [[멀티미디어 학습 원리]]') as { content: Array<{ content?: Array<{ type: string; attrs?: Record<string, unknown> }> }> };
    const link = json.content[0].content!.find((n) => n.type === 'wikiLink')!;
    expect(link.attrs).toMatchObject({ targetDocId: '멀티미디어 학습 원리', label: '멀티미디어 학습 원리' });
  });

  it('표 직렬화', () => {
    const md = '| a | b |\n| --- | --- |\n| 1 | 2 |';
    const json = markdownToJson(md) as { content: Array<{ type: string }> };
    expect(json.content[0].type).toBe('table');
    expect(jsonToMarkdown(json)).toMatch(/\|\s*a\s*\|\s*b\s*\|/);
  });

  it('단일 줄바꿈·인용구·표·이중 이스케이프된 &nbsp; / &lt; / &gt; 복원 및 코드 블록 보존', () => {
    const md = [
      '&nbsp;',
      '&nbsp;',
      '그러나 &amp;lt;킹덤 오브 헤븐&amp;gt;의 보두앵 4세가',
      '',
      '> [!note] 제목 &lt;킹덤&gt;',
      '> &nbsp;',
      '> 본문 &lt;헤븐&gt;',
      '',
      '| 열 | 값 |',
      '| --- | --- |',
      '| &nbsp; | &lt;태그&gt; |',
      '',
      '```html',
      '<div>&lt;코드&gt;&nbsp;</div>',
      '```',
      '',
      '인라인 코드 `&lt;span&gt;&nbsp;` 유지',
    ].join('\n');

    const json = markdownToJson(md) as { content: Array<Record<string, unknown>> };
    const serialized = JSON.stringify(json);

    // 일반 문장/표/콜아웃에는 리터럴 &nbsp;, &lt;, &gt; 가 남아있지 않아야 함
    const nonCodeNodes = json.content.filter((n) => n.type !== 'codeBlock');
    const nonCodeText = JSON.stringify(
      nonCodeNodes.map((n) => {
        if (n.type === 'paragraph' && Array.isArray(n.content)) {
          return {
            ...n,
            content: n.content.filter(
              (c: Record<string, unknown>) =>
                !Array.isArray(c.marks) || !c.marks.some((m: Record<string, unknown>) => m.type === 'code'),
            ),
          };
        }
        return n;
      }),
    );
    expect(nonCodeText).not.toContain('&nbsp;');
    expect(nonCodeText).not.toContain('&lt;');
    expect(nonCodeText).not.toContain('&gt;');
    expect(nonCodeText).toContain('그러나 <킹덤 오브 헤븐>의 보두앵 4세가');
    expect(nonCodeText).toContain('제목 <킹덤>');
    expect(nonCodeText).toContain('<태그>');

    // 코드 블록과 인라인 코드는 원형 유지
    const codeBlock = json.content.find((n) => n.type === 'codeBlock') as { content?: Array<{ text?: string }> };
    expect(codeBlock?.content?.[0]?.text).toBe('<div>&lt;코드&gt;&nbsp;</div>');
    expect(serialized).toContain('`&lt;span&gt;&nbsp;`'.slice(1, -1));
  });

  it('Issue #83: GFM 체크리스트 및 비정상 listItem 구문 파싱 시 스키마 검증과 BlockId 부여가 크래시 없이 통과한다', () => {
    const cases = [
      '- [ ] 할 일',
      '- [x] 완료',
      '* [ ] 별표 작업',
      '+ [ ] 플러스 작업',
      '- [ ] **굵게** 텍스트',
      '- 상위 항목\n  - [ ] 중첩 체크리스트',
      '-   \n  들여쓴 텍스트',
      '- \t\n  탭 줄바꿈 텍스트',
      '1. \n   # 리스트 안 제목',
    ];

    for (const md of cases) {
      const json = markdownToJson(md);
      const ed = new Editor({
        extensions: buildExtensions({ noteId: 'test-issue-83' }),
        content: json as never,
      });

      expect(() => ed.state.doc.check()).not.toThrow();
      expect(() =>
        ed.view.dispatch(ed.state.tr.setMeta(ASSIGN_IDS_META, true).setMeta('addToHistory', false)),
      ).not.toThrow();
      expect(() => ed.commands.insertContent(' 추가')).not.toThrow();
      ed.destroy();
    }

    // 체크리스트의 [ ] / [x] 및 인라인 굵게 서식 보존 확인
    const boldTask = markdownToJson('- [ ] **굵게** 텍스트') as {
      content: Array<{ content?: Array<{ content?: Array<{ content?: Array<{ text?: string; marks?: Array<{ type: string }> }> }> }> }>;
    };
    const paraContent = boldTask.content[0].content?.[0].content?.[0].content ?? [];
    expect(paraContent.map((n) => n.text).join('')).toContain('[ ]');
    expect(paraContent.some((n) => n.text === '굵게' && n.marks?.some((m) => m.type === 'bold'))).toBe(true);

    // 코드 블록과 인라인 코드 내부의 '- [ ]' 는 이스케이프되지 않고 원형 유지
    const codeMd = '```md\n- [ ] code block\n```\n\n인라인 `- [ ] inline` 유지';
    const codeJson = markdownToJson(codeMd) as { content: Array<Record<string, unknown>> };
    const codeBlock = codeJson.content.find((n) => n.type === 'codeBlock') as { content?: Array<{ text?: string }> };
    expect(codeBlock?.content?.[0]?.text).toBe('- [ ] code block');
    expect(JSON.stringify(codeJson)).toContain('- [ ] inline');
  });

  it('Issue #83: 기저장된 비정상 listItem JSON AST(직계 text, 빈 listItem, heading 시작)를 정상 스키마로 복구한다', () => {
    const brokenDoc = {
      type: 'doc',
      content: [
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [] }, { type: 'text', text: '누락된 단락' }] },
            { type: 'listItem', content: [{ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '제목' }] }] },
            { type: 'listItem' },
          ],
        },
      ],
    };

    const fixed = normalizeMarkdownListItems(brokenDoc);
    const ed = new Editor({
      extensions: buildExtensions({ noteId: 'test-heal-83' }),
      content: fixed as never,
    });
    expect(() => ed.state.doc.check()).not.toThrow();
    expect(() =>
      ed.view.dispatch(ed.state.tr.setMeta(ASSIGN_IDS_META, true).setMeta('addToHistory', false)),
    ).not.toThrow();
    ed.destroy();
  });
});
