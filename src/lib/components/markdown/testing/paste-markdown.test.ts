import { describe, expect, it } from 'vitest';
import { looksLikeMarkdown } from '$lib/components/markdown/editor/paste-markdown';

describe('looksLikeMarkdown', () => {
	it('accepts block Markdown constructs', () => {
		expect(looksLikeMarkdown('# 标题')).toBe(true);
		expect(looksLikeMarkdown('### 三级标题\n正文')).toBe(true);
		expect(looksLikeMarkdown('```ts\nconst a = 1;\n```')).toBe(true);
		expect(looksLikeMarkdown('~~~\nplain fence\n~~~')).toBe(true);
		expect(looksLikeMarkdown('- 项一\n- 项二')).toBe(true);
		expect(looksLikeMarkdown('1. 第一步\n2. 第二步')).toBe(true);
		expect(looksLikeMarkdown('> 引用内容')).toBe(true);
		expect(looksLikeMarkdown('普通开头\n\n**后面有粗体**')).toBe(true);
		expect(looksLikeMarkdown('# 标题\r\n\r\n正文')).toBe(true);
	});

	it('accepts a pipe table with a divider row', () => {
		expect(looksLikeMarkdown(['| 名称 | 值 |', '| --- | :---: |', '| a | b |'].join('\n'))).toBe(
			true
		);
		expect(looksLikeMarkdown('名称 | 值\n--- | ---\na | b')).toBe(true);
	});

	it('accepts unambiguous inline spans', () => {
		expect(looksLikeMarkdown('![图](https://example.com/a.png)')).toBe(true);
		expect(looksLikeMarkdown('[文本](https://example.com)')).toBe(true);
		expect(looksLikeMarkdown('这是 **粗体** 文本')).toBe(true);
		expect(looksLikeMarkdown('这是 ~~删除~~ 文本')).toBe(true);
		expect(looksLikeMarkdown('这是 ==高亮== 文本')).toBe(true);
	});

	it('rejects prose, bare URLs, empty and oversized input', () => {
		expect(looksLikeMarkdown('')).toBe(false);
		expect(looksLikeMarkdown('   \n\t ')).toBe(false);
		expect(looksLikeMarkdown('今天天气很好，我们出去散步吧。')).toBe(false);
		expect(looksLikeMarkdown('这是一段普通的中文句子，包含标点符号。')).toBe(false);
		expect(looksLikeMarkdown('The quick brown fox jumps over the lazy dog.')).toBe(false);
		expect(looksLikeMarkdown('https://example.com/path?q=1')).toBe(false);
		expect(looksLikeMarkdown('http://example.com/')).toBe(false);
		expect(looksLikeMarkdown('C# 是一种编程语言')).toBe(false);
		expect(looksLikeMarkdown('#标题')).toBe(false);
		expect(looksLikeMarkdown('-不是列表')).toBe(false);
		expect(looksLikeMarkdown('1.没有空格')).toBe(false);
		expect(looksLikeMarkdown('a | b')).toBe(false);
		expect(looksLikeMarkdown('| --- | --- |')).toBe(false);
		expect(looksLikeMarkdown('a == b')).toBe(false);
		expect(looksLikeMarkdown(`# 标题\n${'a'.repeat(100 * 1024)}`)).toBe(false);
	});
});
