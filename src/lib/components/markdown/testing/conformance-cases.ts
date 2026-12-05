/**
 * Conformance case set -- maps the layered markdown spec v0.3 (4/5/9).
 *
 * Every case runs on both the server pipeline (src/lib/server/markdown.ts)
 * and the client light pipeline (markdown-config.ts); both outputs must
 * satisfy the assertions.
 *
 * Assertions use contains/notContains instead of full HTML snapshots: the
 * two pipelines differ in code-highlighting output (Shiki vs plain text),
 * and smallest-common-subset assertions lock behavior while staying robust
 * to implementation details.
 *
 * Maintenance: migration batches append target-behavior cases here first
 * (red); implementations turn them green. ids are stable and the spec
 * section lives in the `spec` field.
 */

export interface ConformanceCase {
	/** stable id, shaped <layer>-<item>-<slug> */
	id: string;
	/** the spec section it maps to, e.g. "§4.2" */
	spec: string;
	/** input markdown source */
	input: string;
	/** fragments the rendered output must contain */
	contains: string[];
	/** fragments the rendered output must not contain */
	notContains?: string[];
}

export const conformanceCases: ConformanceCase[] = [
	// L0 base
	{
		id: 'l0-basic-emphasis',
		spec: '§1',
		input: '这是 **加粗** 与 *斜体* 文本',
		contains: ['<strong>加粗</strong>', '<em>斜体</em>']
	},
	{
		id: 'l0-inline-code-protects-markers',
		spec: '§4.2',
		input: '行内 `a || b == c #x# GH@user` 不解析',
		contains: ['<code>a || b == c #x# GH@user</code>'],
		notContains: ['<span class="spoiler">', '<span class="tag">', 'class="mention"']
	},
	{
		id: 'l0-backslash-escape',
		spec: '§4.4',
		input: '字面 \\*星号\\* 与 \\\\ 反斜杠',
		contains: ['*星号*', '\\']
	},
	{
		id: 'l0-fenced-code',
		spec: '§1',
		input: '```\nconst x = 1\n```',
		contains: ['<pre', '<code']
	},

	// L1 base (GFM)
	{
		id: 'l1-strikethrough',
		spec: '§1',
		input: '~~删除线~~',
		contains: ['<del>删除线</del>']
	},
	{
		id: 'l1-task-list',
		spec: '§1',
		input: '- [ ] 待办\n- [x] 完成',
		contains: ['type="checkbox"', '待办', '完成']
	},
	{
		id: 'l1-table',
		spec: '§1',
		input: '| 左 | 右 |\n| :-- | --: |\n| a | b |',
		contains: ['<table>', '<th', 'a', 'b']
	},
	{
		id: 'l1-autolink',
		spec: '§1',
		input: '<https://example.com>',
		contains: ['<a href="https://example.com"']
	},
	{
		id: 'l1-footnote',
		spec: '§2 #3',
		input: '正文[^1]\n\n[^1]: 脚注内容',
		contains: ['脚注内容']
	},

	// L2 inline
	{
		id: 'l2-math-inline',
		spec: '§2 #2',
		input: '质能方程 $E=mc^2$ 成立',
		contains: ['katex'],
		notContains: ['$E=mc^2$']
	},
	{
		id: 'l2-math-block',
		spec: '§2 #2',
		input: '$$\n\\int_0^1 x\\,dx\n$$',
		contains: ['katex-display']
	},
	{
		id: 'l2-math-error-recovers',
		spec: '§5',
		input: '$\\foo{bar}$',
		contains: ['katex']
	},
	{
		id: 'l2-spoiler-inline',
		spec: '§2 #6',
		input: '剧透 ||隐藏内容|| 结束',
		// title = original-text tooltip (hover); tabindex provides keyboard reachability
		// (:focus reveals it)
		contains: ['<span class="spoiler" title="隐藏内容" tabindex="0">隐藏内容</span>']
	},
	{
		// The "explicitly absent" list of spec 2 retires the #x# syntax; tags move
		// to the 4.5 whitelist <tag> element, styled by the site layer (L3) via
		// element selectors — the renderer adds no class
		id: 'l2-tag-html-element',
		spec: '§4.5',
		input: '标记 <tag>重要</tag> 结束',
		contains: ['<tag>重要</tag>']
	},

	// L2 inline: ==mark== (micromark attention)
	{
		id: 'l2-mark-basic',
		spec: '§2 #5',
		input: '高亮 ==重点== 结束',
		contains: ['<mark>重点</mark>']
	},
	{
		id: 'l2-mark-flanking-space-separated',
		spec: '§4.3',
		input: 'a == b == c',
		contains: ['a == b == c'],
		notContains: ['<mark>']
	},
	{
		id: 'l2-mark-flanking-plus-increment',
		spec: '§4.3',
		input: 'i++ == ++i',
		contains: ['i++ == ++i'],
		notContains: ['<mark>']
	},
	{
		id: 'l2-mark-flanking-punctuation-boundary',
		spec: '§4.3',
		input: '这是（==重点==）注意',
		contains: ['<mark>重点</mark>']
	},
	{
		id: 'l2-mark-escape',
		spec: '§4.4',
		input: '字面 \\=\\=x\\=\\= 不高亮',
		contains: ['==x=='],
		notContains: ['<mark>']
	},
	{
		id: 'l2-mark-inside-math-disabled',
		spec: '§4.2',
		input: '$a == b$',
		contains: ['katex'],
		notContains: ['<mark>']
	},
	{
		id: 'l2-mark-inside-inline-code-disabled',
		spec: '§4.2',
		input: '行内代码 `==x==` 不解析',
		contains: ['<code>==x==</code>'],
		notContains: ['<mark>']
	},
	{
		id: 'l2-mark-table-cell-allowed',
		spec: '§4.2',
		input: '| a | ==b== |\n| --- | --- |',
		contains: ['<mark>b</mark>']
	},
	{
		id: 'l2-mark-nested-with-emphasis',
		spec: '§4.1',
		input: '==*斜体加亮*==',
		// lock the full nested structure: a missing wrapper or wrong order must fail
		contains: ['<mark><em>斜体加亮</em></mark>']
	},
	{
		id: 'l2-mark-odd-markers-stay-literal',
		spec: '§2 #5',
		input: '三个 === 定界符保持字面',
		contains: ['==='],
		notContains: ['<mark>']
	},

	// L2 inline: ||spoiler|| guards (micromark attention)
	{
		id: 'l2-spoiler-flanking-space-separated',
		spec: '§4.3',
		input: 'a || b || c',
		contains: ['a || b || c'],
		notContains: ['class="spoiler"']
	},
	{
		id: 'l2-spoiler-escape',
		spec: '§4.4',
		input: '字面 \\|\\|x\\|\\| 不剧透',
		contains: ['||x||'],
		notContains: ['class="spoiler"']
	},
	{
		id: 'l2-spoiler-inside-math-disabled',
		spec: '§4.2',
		input: '$‖x‖ 与 a || b$',
		contains: ['katex'],
		notContains: ['class="spoiler"']
	},
	{
		// 4.2 table-cell ban on `||` in practice: a bare `||` is consumed by the
		// GFM table structure as a cell delimiter (not a spoiler concern); what can
		// enter cell inline content is the escaped form `\|\|`, which must stay
		// literal and never become a spoiler.
		id: 'l2-spoiler-table-cell-disabled',
		spec: '§4.2',
		input: '| a | x \\|\\|剧透\\|\\| y |\n| --- | --- |',
		notContains: ['class="spoiler"'],
		contains: ['||剧透||']
	},
	{
		id: 'l2-spoiler-odd-markers-stay-literal',
		spec: '§2 #6',
		input: '三个 ||| 定界符保持字面',
		contains: ['|||'],
		notContains: ['class="spoiler"']
	},

	// L2 inline: math guard (2 #2)
	{
		id: 'l2-math-guard-price-pair',
		spec: '§2 #2',
		input: '价格 $5,成本 $3 均为字面',
		notContains: ['katex'],
		contains: ['$5']
	},
	{
		id: 'l2-math-guard-letter-before-opener',
		spec: '§2 #2',
		input: '字母后$x+y$保持字面',
		notContains: ['katex'],
		contains: ['$x+y$']
	},
	{
		id: 'l2-math-guard-digit-after-closer',
		spec: '§2 #2',
		input: '$1+1$2 后跟数字保持字面',
		notContains: ['katex'],
		contains: ['$1+1$']
	},
	{
		id: 'l2-math-guard-underscore-before-opener',
		spec: '§2 #2',
		input: '变量 tail_$x$ 保持字面',
		notContains: ['katex'],
		contains: ['$x$']
	},
	{
		id: 'l2-math-guard-unicode-digit-after-closer',
		spec: '§2 #2',
		input: '$x$１ 全角数字保持字面',
		notContains: ['katex'],
		contains: ['$x$']
	},

	// L2 inline: mention (§2 #4 / §3.5)
	{
		id: 'l2-mention-bare-gh',
		spec: '§2 #4',
		input: '找 @gh:someone 看看',
		// attribute order is a hast serialization detail — assert the parts
		contains: ['class="mention"', 'href="@gh:someone"', '>@gh:someone</a>']
	},
	{
		id: 'l2-mention-link-form',
		spec: '§3.5',
		input: '[自定义名](@gh:someone) 链接式',
		contains: ['href="@gh:someone"', '自定义名']
	},
	{
		id: 'l2-mention-platforms',
		spec: '§2 #4',
		input: '@tw:jack 与 @tg:ann',
		contains: ['href="@tw:jack"', 'href="@tg:ann"']
	},
	{
		id: 'l2-mention-unknown-platform-literal',
		spec: '§5',
		input: '未知平台 @ft:someone 保持字面',
		notContains: ['class="mention"'],
		contains: ['@ft:someone']
	},
	{
		id: 'l2-mention-needs-boundary',
		spec: '§2 #4',
		input: '字母后@gh:x 不触发',
		contains: ['@gh:x'],
		notContains: ['class="mention"']
	},
	{
		id: 'l2-mention-after-punctuation',
		spec: '§2 #4',
		input: '（@gh:x）标点后触发',
		contains: ['href="@gh:x"']
	},
	{
		id: 'l2-mention-email-unaffected',
		spec: '§2 #4',
		input: '邮件 foo@example.com 正常',
		notContains: ['class="mention"'],
		contains: ['foo@example.com']
	},
	{
		// regex semantics of the plan's `{1,40}`: the first 40 characters form
		// the mention, everything beyond stays literal text
		id: 'l2-mention-username-max-40',
		spec: '§2 #4',
		input: '@gh:' + 'a'.repeat(41),
		contains: ['href="@gh:' + 'a'.repeat(40) + '"'],
		notContains: ['href="@gh:' + 'a'.repeat(41) + '"']
	},
	{
		// inside a link label a mention must stay literal — an anchor nested in
		// the label would truncate the outer link (port of the official
		// autolink-literal `previousUnbalanced` guard)
		id: 'l2-mention-inside-link-label-literal',
		spec: '§2 #4',
		input: '[见 @gh:x 说明](https://example.com)',
		contains: ['href="https://example.com"', '>见 @gh:x 说明</a>'],
		notContains: ['class="mention"']
	},

	// §4.5 raw-HTML whitelist and stripping
	{
		id: 'l45-whitelist-kbd-kept',
		spec: '§4.5',
		input: '按 <kbd>Ctrl</kbd> 键',
		contains: ['<kbd>Ctrl</kbd>']
	},
	{
		id: 'l45-whitelist-details-kept',
		spec: '§4.5',
		input: '<details open><summary>展开</summary>内容</details>',
		contains: ['<details', '<summary>展开</summary>', '内容']
	},
	{
		id: 'l45-raw-img-stripped',
		spec: '§4.5',
		input: '前面 <img src="https://evil.example/x.png" onerror="alert(1)"> 后面',
		notContains: ['<img', 'onerror'],
		contains: ['前面', '后面']
	},
	{
		id: 'l45-script-stripped',
		spec: '§6',
		input: '安全 <script>alert(1)</script> 通过',
		notContains: ['<script', 'alert'],
		contains: ['安全', '通过']
	},
	{
		id: 'l45-iframe-stripped',
		spec: '§4.5',
		input: '<iframe src="https://evil.example"></iframe>内容',
		notContains: ['<iframe'],
		contains: ['内容']
	},
	{
		id: 'l45-style-tag-stripped',
		spec: '§4.5',
		input: '<style>p{color:red}</style>文本',
		notContains: ['<style', 'color:red'],
		contains: ['文本']
	},
	{
		id: 'l45-event-handler-stripped',
		spec: '§4.5',
		input: '<kbd onmouseover="alert(1)">x</kbd>',
		notContains: ['onmouseover', 'alert'],
		contains: ['<kbd', 'x']
	},
	{
		id: 'l45-javascript-href-blocked',
		spec: '§6',
		input: '[链接](javascript:alert(1)) 保持安全',
		notContains: ['javascript:'],
		contains: ['链接']
	},
	{
		id: 'l45-data-src-blocked',
		spec: '§4.5',
		input: '![x](data:image/png;base64,AAAA)',
		notContains: ['data:image'],
		contains: ['x']
	},
	{
		id: 'l45-unknown-tag-unwrapped',
		spec: '§4.5',
		input: '<custom-el>剥壳保文本</custom-el>',
		notContains: ['<custom-el>'],
		contains: ['剥壳保文本']
	},
	{
		// micromark-extension-directive parses a bare `:word` out of ordinary
		// prose; the closed L2 set has no text/leaf directives, so the literal
		// source must come back (spec 5: content is never swallowed)
		id: 'l5-text-directive-restored-literal',
		spec: '§5',
		input: '说明:内容 与 12:30 保持字面',
		contains: ['说明:内容', '12:30'],
		notContains: ['<div']
	},

	// L2 block
	{
		id: 'l2-alert-note-basic',
		spec: '§3.1',
		input: '> [!NOTE]\n> 提示内容',
		contains: ['alert alert-note', '提示内容']
	},
	{
		id: 'l2-alert-title',
		spec: '§3.1',
		input: '> [!TIP] 自定义标题\n> 正文',
		contains: ['alert alert-tip', '<p class="alert-title">自定义标题</p>', '正文']
	},
	{
		id: 'l2-alert-nested-markdown',
		spec: '§3.1',
		input: '> [!WARNING]\n> - 项一\n> - 项二\n>\n> **粗体**',
		contains: ['alert alert-warning', '<li>项一</li>', '<li>项二</li>', '<strong>粗体</strong>']
	},
	{
		id: 'l2-alert-nested-quote',
		spec: '§3.1',
		input: '> [!IMPORTANT] 标题\n> > 嵌套引用',
		contains: ['alert alert-important', '<blockquote>', '嵌套引用']
	},
	{
		id: 'l2-alert-case-insensitive',
		spec: '§3.1',
		input: '> [!Caution] 小写\n> 内容',
		contains: ['alert alert-caution', '小写']
	},
	{
		// hard break (two trailing spaces) must split title from body as well
		id: 'l2-alert-hard-break-title',
		spec: '§3.1',
		input: '> [!NOTE] 标题  \n> 正文',
		contains: ['<p class="alert-title">标题</p>', '<p>正文</p>']
	},
	{
		// spec 3.1 fixed migration mapping: error/danger -> CAUTION, success -> TIP
		id: 'l2-alert-alias-danger',
		spec: '§3.1',
		input: '> [!DANGER] 旧别名\n> 内容',
		contains: ['alert alert-caution', '旧别名']
	},
	{
		id: 'l2-alert-unknown-marker-fallback',
		spec: '§5',
		input: '> [!UNKNOWN] 未知标记\n> 正文',
		contains: ['<blockquote>', '[!UNKNOWN] 未知标记'],
		notContains: ['alert']
	},
	{
		id: 'l2-alert-plain-quote-untouched',
		spec: '§3.1',
		input: '> 普通引用内容',
		contains: ['<blockquote>', '普通引用内容'],
		notContains: ['alert']
	},
	{
		id: 'l2-html-sup-sub',
		spec: '§4.5',
		input: 'x<sup>2</sup> 与 y<sub>1</sub>',
		contains: ['<sup>2</sup>', '<sub>1</sub>']
	},

	// 5 error recovery
	{
		id: 'l5-unknown-container-renders-content',
		spec: '§5',
		input: ':::unknownbox\n正文照常\n:::',
		contains: ['正文照常']
	},
	{
		id: 'l5-unknown-lang-falls-back',
		spec: '§5',
		input: '```nosuchlang\nplain text\n```',
		contains: ['<pre', 'plain text']
	},
	// ── Code fence info string (§3.3) ──
	{
		id: 'l2-code-meta-collapsed',
		spec: '§3.3',
		input: '```ts {collapsed}\nhello\n```',
		contains: ['<details', 'md-code-collapsed', 'hello'],
		notContains: ['{collapsed']
	},
	{
		id: 'l2-code-meta-collapsed-to-line',
		spec: '§3.3',
		input: '```ts {collapsed=10}\nhello\n```',
		contains: ['<details', 'data-md-collapse="10"'],
		notContains: ['{collapsed']
	},
	{
		id: 'l2-code-meta-title',
		spec: '§3.3',
		input: '```ts {title="核心逻辑"}\nhello\n```',
		contains: ['核心逻辑', 'hello'],
		notContains: ['{title']
	},
	{
		id: 'l2-code-meta-title-collapsed-summary',
		spec: '§3.3',
		input: '```ts {collapsed title="核心逻辑"}\nhello\n```',
		contains: ['<summary>核心逻辑</summary>', 'hello']
	},
	{
		// EVERY brace block is consumed: a second block must not leak to
		// pretty-code as a server-only caption (double-pipeline drift)
		id: 'l2-code-meta-residual-block-consumed',
		spec: '§3.3',
		input: '```ts {collapsed} {title="X"}\nhello\n```',
		contains: ['<summary>X</summary>', 'hello'],
		notContains: ['figcaption']
	},
	{
		id: 'l2-code-meta-empty-title-falls-back',
		spec: '§3.3',
		input: '```ts {collapsed title=""}\nhello\n```',
		contains: ['<summary>代码</summary>']
	},
	{
		// `=N` accepts decimal digits only: an 0x-prefixed form is rejected
		// with a warning and the block stays expanded
		id: 'l2-code-meta-collapsed-non-decimal',
		spec: '§3.3',
		input: '```ts {collapsed=0x1f}\nhello\n```',
		contains: ['hello'],
		notContains: ['md-code-collapsed', '{collapsed']
	},
	{
		id: 'l2-code-meta-unknown-key-ignored',
		spec: '§3.3',
		input: '```ts {bogus=1}\nhello\n```',
		contains: ['hello'],
		notContains: ['bogus', '{bogus']
	},
	{
		id: 'l2-code-meta-plain-fence-untouched',
		spec: '§3.3',
		input: '```ts\nhello\n```',
		contains: ['<pre', 'hello'],
		notContains: ['md-code-collapsed']
	},
	{
		id: 'l5-content-never-swallowed',
		spec: '§5',
		input: ':::info\n孤儿容器内容',
		contains: ['孤儿容器内容']
	},
	// ── Embed detection (§3.4 ①-⑤) ──
	{
		id: 'l2-embed-extension-image',
		spec: '§3.4 ③',
		input: '![](https://example.com/pic.webp?w=100#x)',
		contains: ['<img', 'pic.webp'],
		notContains: ['embed-card']
	},
	{
		id: 'l2-embed-provider-card',
		spec: '§3.4 ④',
		input: '![repo](https://github.com/foo/bar)',
		contains: [
			'class="embed-card',
			'data-embed="gh-repo"',
			'data-url="https://github.com/foo/bar"'
		],
		notContains: ['<img']
	},
	{
		id: 'l2-embed-generic-card-zero-request',
		spec: '§3.4 ⑤',
		input: '![我的站点](https://unknown.example/page)',
		contains: ['class="embed-card', 'data-embed="generic"', '我的站点'],
		notContains: ['<img']
	},
	{
		id: 'l2-embed-tail-type-wins',
		spec: '§3.4 ①',
		input: '![x](https://github.com/foo/bar) {type=image}',
		contains: ['<img'],
		notContains: ['embed-card']
	},
	{
		id: 'l2-embed-container-images-wins',
		spec: '§3.4 ②',
		input: ':::grid{type=images}\n![x](https://github.com/foo/bar)\n:::',
		contains: ['<img'],
		notContains: ['embed-card']
	},
	{
		// an image inside a link stays an image: replacing it would nest
		// anchors and parse5 empties the outer link
		id: 'l2-embed-image-inside-link-stays-image',
		spec: '§3.4',
		input: '[![x](https://github.com/foo/bar)](https://example.com)',
		contains: ['<a href="https://example.com"', '<img'],
		notContains: ['embed-card']
	},
	{
		id: 'l2-embed-container-masonry-images',
		spec: '§3.4 ②',
		input: ':::grid{layout=masonry}\n![x](https://github.com/foo/bar)\n:::',
		contains: ['<img'],
		notContains: ['embed-card']
	},
	{
		id: 'l2-embed-container-carousel-images',
		spec: '§3.4 ②',
		input: ':::grid{layout=carousel}\n![x](https://github.com/foo/bar)\n:::',
		contains: ['<img'],
		notContains: ['embed-card']
	},
	{
		id: 'l2-embed-plain-link-untouched',
		spec: '§3.4',
		input: '[文本](https://github.com/foo/bar)',
		contains: ['<a href="https://github.com/foo/bar"'],
		notContains: ['embed-card']
	},
	{
		// A bare URL paragraph now promotes to the LinkCard placeholder
		// (see l2-link-card-* below); it must still never become an
		// `embed-card` - the `!` embed path stays the only embed entry.
		id: 'l2-embed-bare-url-untouched',
		spec: '§3.4',
		input: 'https://github.com/foo/bar',
		contains: ['<a href="https://github.com/foo/bar"'],
		notContains: ['embed-card']
	},
	// ── LinkCard auto-promotion (§3.4 ⑤ tail) ──
	// Conservative: only a paragraph whose entire content is one bare https
	// URL. Everything else keeps the ordinary autolink rendering.
	{
		id: 'l2-link-card-promote-standalone',
		spec: '§3.4 ⑤',
		input: 'https://example.com/post/1',
		contains: ['<a href="https://example.com/post/1"', 'md-link-card']
	},
	{
		id: 'l2-link-card-promote-query-hash',
		spec: '§3.4 ⑤',
		input: 'https://example.com/a?b=1#c',
		contains: ['<a href="https://example.com/a?b=1#c"', 'md-link-card']
	},
	{
		id: 'l2-link-card-promote-paragraph-boundary',
		spec: '§3.4 ⑤',
		input: '前一段落\n\nhttps://example.com/only',
		contains: ['前一段落', '<a href="https://example.com/only"', 'md-link-card']
	},
	{
		id: 'l2-link-card-inline-stays-link',
		spec: '§3.4',
		input: '看 https://example.com 这个',
		contains: ['<a href="https://example.com"'],
		notContains: ['md-link-card']
	},
	{
		id: 'l2-link-card-blockquote-stays-link',
		spec: '§3.4',
		input: '> https://example.com',
		contains: ['<blockquote>', '<a href="https://example.com"'],
		notContains: ['md-link-card']
	},
	{
		id: 'l2-link-card-list-stays-link',
		spec: '§3.4',
		input: '- https://example.com',
		contains: ['<li>', '<a href="https://example.com"'],
		notContains: ['md-link-card']
	},
	{
		// `<url>` is an explicit autolink, not a bare URL: unchanged.
		id: 'l2-link-card-angle-autolink-stays-link',
		spec: '§3.4',
		input: '<https://example.com>',
		contains: ['<a href="https://example.com"'],
		notContains: ['md-link-card']
	},
	{
		id: 'l2-link-card-markdown-link-stays-link',
		spec: '§3.4',
		input: '[https://example.com](https://example.com)',
		contains: ['<a href="https://example.com"'],
		notContains: ['md-link-card']
	},
	{
		// https only: a plain-http URL keeps the ordinary link.
		id: 'l2-link-card-http-stays-link',
		spec: '§3.4',
		input: 'http://example.com',
		contains: ['<a href="http://example.com"'],
		notContains: ['md-link-card']
	},
	{
		id: 'l2-link-relative',
		spec: '3.4',
		input: '[站内](/posts/hello-world) 链接',
		contains: ['<a href="/posts/hello-world">站内</a>']
	},
	{
		id: 'l2-embed-lair-relative',
		spec: '§3.4 ④',
		input: '![站内](/posts/hello-world)',
		contains: ['data-embed="lair"'],
		notContains: ['<img']
	},
	{
		// The mermaid pass must see the pristine `pre > code.language-mermaid`
		// node: rehype-pretty-code rebuilds the block and drops the language
		// class, which is why the pass runs before it (and on both pipelines)
		id: 'l2-code-mermaid-mount-point',
		spec: '§3.3',
		input: '```mermaid\ngraph TD; A-- B\n```',
		contains: ['<div class="mermaid">', 'graph TD; A-- B'],
		notContains: ['language-mermaid']
	},
	{
		// line numbers are ON by default (spec 3.3: the only key is linenos=off)
		id: 'l2-code-linenos-default',
		spec: '§3.3',
		input: '```ts\nconst a = 1;\nconst b = 2;\n```',
		contains: ['class="md-code-line"', 'md-code-linenos']
	},
	{
		// `linenos=off` opts out: the line structure stays (styling hook), the
		// numbering class and its marker are gone from the output
		id: 'l2-code-linenos-off',
		spec: '§3.3',
		input: '```ts {linenos=off}\nconst a = 1;\n```',
		// the off-marker is kept: it is the off-state evidence and keeps the
		// line pass idempotent
		contains: ['class="md-code-line"', 'md-linenos-off'],
		notContains: ['md-code-linenos"']
	},
	{
		// collapsed=N previews the first N lines in the collapsed state: lines
		// beyond N carry a marker class that the stylesheet hides while closed
		id: 'l2-code-collapse-preview',
		spec: '§3.3',
		input: '```ts {collapsed=2}\nconst a = 1;\nconst b = 2;\nconst c = 3;\n```',
		// the preview is keyed on the data attribute (the CSS hook), not a class
		contains: ['data-md-collapse="2"', 'class="md-code-line md-code-line-hidden"'],
		notContains: ['md-code-preview', 'md-linenos-off']
	},
	{
		// the combination exercises the preview limit and the off-marker together
		id: 'l2-code-collapse-with-linenos-off',
		spec: '§3.3',
		input: '```ts {collapsed=1 linenos=off}\nconst a = 1;\nconst b = 2;\n```',
		contains: ['class="md-code-line md-code-line-hidden"', 'md-linenos-off'],
		notContains: ['md-code-linenos"']
	},
	{
		// bare `collapsed` is a FULL collapse: no data attribute, no preview
		id: 'l2-code-collapse-bare-has-no-preview',
		spec: '§3.3',
		input: '```ts {collapsed}\nconst a = 1;\nconst b = 2;\n```',
		contains: ['md-code-collapsed'],
		notContains: ['md-code-line-hidden', 'data-md-collapse']
	},
	{
		// N beyond the line count previews everything (nothing hidden)
		id: 'l2-code-collapse-over-line-count',
		spec: '§3.3',
		input: '```ts {collapsed=9}\nconst a = 1;\nconst b = 2;\n```',
		contains: ['md-code-linenos', 'data-md-collapse="9"'],
		notContains: ['md-code-line-hidden']
	},
	{
		// an empty fence still carries one line span on both pipelines
		id: 'l2-code-empty-fence-line',
		spec: '§3.3',
		input: '```ts\n```',
		contains: ['class="md-code-line"']
	},
	{
		// info-string keys outside the brace block are not part of the closed
		// set: they are stripped so pretty-code cannot render a server-only
		// caption (double-pipeline drift)
		id: 'l2-code-meta-bare-stripped',
		spec: '§3.3',
		input: '```ts title="x"\nconst a = 1;\n```',
		contains: ['class="md-code-line"'],
		notContains: ['figcaption', 'title="x"']
	},
	{
		// documented asymmetry: the closer search does not honour an inner
		// escaped backslash, so `\(a\)` is math whose content ends with a
		// stray backslash (KaTeX degrades it to red text per 5). Registered;
		// the even case (`\(x\)`) stays literal.
		id: 'l2-math-paren-odd-escape-is-math',
		spec: '§2 #2/§4.4',
		input: '\\(a\\\\\\)',
		contains: ['katex']
	},
	{
		// the payload matters: an empty KaTeX box also contains "katex"
		id: 'l2-math-paren-inline',
		spec: '§2 #2',
		input: '前文 \\(x^2\\) 后文',
		contains: ['application/x-tex">x^2<'],
		notContains: ['(x^2)']
	},
	{
		// `\[…\]` is not implemented: a display math node is block-level in
		// mdast while the brackets sit inside a paragraph (registered as a spec
		// question). The escape chain therefore leaves it literal.
		id: 'l2-math-bracket-form-literal',
		spec: '§2 #2',
		input: '前文 \\[x\\] 后文',
		contains: ['[x]'],
		notContains: ['katex']
	},
	{
		// no closer → the core escape wins and the parenthesis stays literal
		id: 'l2-math-paren-unmatched-literal',
		spec: '§2 #2',
		input: 'a \\( b',
		contains: ['a ( b'],
		notContains: ['katex']
	},
	{
		// an escaped backslash keeps everything literal
		id: 'l2-math-paren-escaped-literal',
		spec: '§2 #2/§4.4',
		input: '\\\\(x\\\\)',
		contains: ['\\(x\\)'],
		notContains: ['katex']
	},
	{
		// code spans isolate the syntax (4.2)
		id: 'l2-math-paren-inside-code-disabled',
		spec: '§2 #2/§4.2',
		input: '`\\(x\\)`',
		contains: ['<code>\\(x\\)</code>'],
		notContains: ['katex']
	},
	{
		// both spellings render, with the payload of each (a digit after the
		// paren form is fine: the `$` heuristics do not apply to it)
		id: 'l2-math-paren-equals-dollar',
		spec: '§2 #2',
		input: '\\(p\\) 与 $q$',
		contains: ['application/x-tex">p<', 'application/x-tex">q<']
	},
	{
		// the guard exempts the unambiguous spelling: a digit after the closer
		// must not corrupt the formula (it used to restore the source from the
		// wrong offset and eat the opening marker)
		id: 'l2-math-paren-digit-after-closer-kept',
		spec: '§2 #2',
		input: '文本\\(x\\)2',
		contains: ['application/x-tex">x<'],
		notContains: ['x\\)2']
	},
	{
		// and a letter before the opener does not switch it off either
		id: 'l2-math-paren-letter-before-opener-kept',
		spec: '§2 #2',
		input: '文本a\\(x\\)',
		contains: ['application/x-tex">x<']
	},
	{
		// empty content renders an empty formula (allowed; no closer needed)
		id: 'l2-math-paren-empty-content',
		spec: '§2 #2',
		input: '前\\(\\)后',
		// an empty formula is not math: no content means the escapes stay literal
		contains: ['()'],
		notContains: ['katex']
	},
	// ── L2 containers (§3.2, grid/tabs/tab/details; gallery/banner retired) ──
	{
		id: 'l2-grid-basic',
		spec: '§3.2',
		input: ':::grid{cols=3 gap=8}\n![](https://example.com/a.png)\n:::',
		contains: ['class="md-grid', 'data-cols="3"', 'data-gap="8"', '<img']
	},
	{
		id: 'l2-grid-layout-type-rows',
		spec: '§3.2',
		input: ':::grid{layout=masonry type=images rows=2}\n![](https://example.com/a.png)\n:::',
		contains: ['data-layout="masonry"', 'data-type="images"', 'data-rows="2"']
	},
	{
		id: 'l2-grid-space-form-disabled',
		spec: '§3.2',
		input: '::: grid {cols=3}\n![x](https://example.com/a.png)\n:::',
		contains: [':::', '<p>'],
		notContains: ['md-grid']
	},
	{
		id: 'l2-grid-unknown-key-ignored',
		spec: '§3.2',
		input: ':::grid{cols=2 bogus=9}\n内容\n:::',
		contains: ['data-cols="2"'],
		notContains: ['bogus']
	},
	{
		id: 'l2-grid-out-of-range-falls-back',
		spec: '§3.2',
		input: ':::grid{cols=99 gap=7}\n内容\n:::',
		contains: ['class="md-grid'],
		notContains: ['data-cols', 'data-gap']
	},
	{
		id: 'l2-tabs-structure',
		spec: '§3.2',
		input:
			'::::tabs\n:::tab{label="标签一"}\n面板一\n:::\n:::tab{label="标签二"}\n面板二\n:::\n::::',
		contains: [
			'class="md-tabs',
			'class="md-tab',
			'md-tab-label',
			'标签一',
			'面板一',
			'标签二',
			'面板二'
		]
	},
	{
		id: 'l2-details-summary-open',
		spec: '§3.2',
		input: ':::details{summary="更多信息" open}\n详情内容\n:::',
		contains: ['<details', 'class="md-details"', '<summary>更多信息</summary>', '详情内容', 'open']
	},
	{
		id: 'l2-spoiler-block-sugar',
		spec: '§3.2',
		input: ':::spoiler{label="点我"}\n剧透内容\n:::',
		contains: ['<details', 'md-spoiler', '<summary>点我</summary>', '剧透内容']
	},
	{
		id: 'l2-spoiler-default-label',
		spec: '§3.2',
		input: ':::spoiler\n内容\n:::',
		contains: ['<summary>剧透</summary>']
	},
	{
		id: 'l2-container-retired-gallery-content-kept',
		spec: '§3.2+§5',
		input: ':::gallery\n![a](https://example.com/a.png)\n:::',
		contains: ['<img', 'a.png'],
		notContains: ['gallery']
	},
	{
		id: 'l2-container-unknown-content-kept',
		spec: '§5',
		input: ':::whatever\n内容保留\n:::',
		contains: ['内容保留']
	},
	// ── 4.5 raw/pipeline origin split ──
	{
		// the forged token value cannot match the runtime random token
		id: 'l45-raw-class-style-stripped',
		spec: '§4.5',
		input: '<div data-md-x="forged" class="x" style="position:fixed">D</div>',
		contains: ['D'],
		notContains: ['class="x"', 'style=', 'data-md-x']
	},
	{
		id: 'l45-raw-element-unwrapped',
		spec: '§4.5',
		input: 'text <b>bold</b> <a href="https://example.com">link</a> end',
		contains: ['bold', 'link'],
		notContains: ['<b>', '<a ']
	},
	{
		id: 'l45-raw-allowed-keeps-kbd-strips-attrs',
		spec: '§4.5',
		input: '<kbd class="k" style="color:red">Ctrl</kbd>',
		contains: ['<kbd>', 'Ctrl'],
		notContains: ['class=', 'style=']
	},
	{
		id: 'l45-raw-id-kept-and-clobbered',
		spec: '§4.5',
		input: '<kbd id="my-key">K</kbd>',
		contains: ['id="user-content-my-key"']
	},
	{
		id: 'l45-raw-span-unwrapped',
		spec: '§4.5',
		input: '<span style="color:red">S</span>',
		contains: ['S'],
		notContains: ['<span', 'style=']
	},
	{
		id: 'l45-raw-video-attrs-reduced',
		spec: '§4.5',
		input: '<video src="https://example.com/v.mp4" class="v" controls="1"></video>',
		contains: ['<video', 'src="https://example.com/v.mp4"'],
		notContains: ['class=', 'controls']
	},
	{
		id: 'l45-pipeline-keeps-classes-and-strips-marker',
		spec: '§4.5',
		input: ':::grid{cols=2}\n内容\n:::',
		contains: ['class="md-grid', 'data-cols="2"'],
		notContains: ['data-md-x', 'dataMdX']
	},
	{
		id: 'l45-pipeline-img-kept-raw-img-dropped',
		spec: '§4.5',
		input: '![a](https://example.com/keep.png)\n\n<img src="https://evil.example/drop.png">',
		contains: ['keep.png'],
		notContains: ['evil.example']
	},
	// an unclosed raw wrapper makes parse5 nest following pipeline nodes inside
	// it; unwrapping must not re-classify those nodes as raw (their token must
	// survive to a decision that never mutates its own input)
	{
		id: 'l45-raw-wrapper-keeps-pipeline-image',
		spec: '§4.5',
		input: '<div class="box">\n\n![a](https://example.com/in-box.png)',
		contains: ['<img', 'in-box.png'],
		notContains: ['class="box"']
	},
	{
		id: 'l45-raw-wrapper-keeps-pipeline-table',
		spec: '§4.5',
		input: '<div class="box">\n\n| a | b |\n| - | - |\n| 1 | 2 |',
		contains: ['<table>', '<td>1</td>'],
		notContains: ['class="box"']
	},
	{
		id: 'l45-raw-wrapper-keeps-container-wrapper',
		spec: '§4.5',
		input: '<div class="box">\n\n:::grid{cols=2}\n内容\n:::',
		contains: ['class="md-grid', 'data-cols="2"'],
		notContains: ['class="box"']
	},
	{
		// closed wrapper with blank lines around the pipeline content
		id: 'l45-raw-closed-wrapper-keeps-pipeline-content',
		spec: '§4.5',
		input: '<div class="w">\n\n![alt](https://example.com/keep.png)\n\n</div>',
		contains: ['<img', 'keep.png'],
		notContains: ['class="w"']
	},
	{
		// inline raw span must lose its shell without touching the pipeline strong
		id: 'l45-raw-inline-span-keeps-pipeline-strong',
		spec: '§4.5',
		input: 'text <span>**bold** more</span> end',
		contains: ['<strong>bold</strong>'],
		notContains: ['<span', '**']
	},
	{
		// a token-shaped forgery on an allowed element still strips its class
		id: 'l45-forged-token-on-allowed-element',
		spec: '§4.5',
		input: '<kbd data-md-x="md1forged" class="x">Ctrl</kbd>',
		contains: ['<kbd>', 'Ctrl'],
		notContains: ['class=']
	},
	{
		id: 'l45-raw-wrapper-nested-raw-still-stripped',
		spec: '§4.5',
		input: '<div class="box">\n\n<b>bold-raw</b>',
		contains: ['bold-raw'],
		notContains: ['<b>', 'class="box"']
	},
	{
		id: 'l2-container-retired-align-content-kept',
		spec: '§3.2+§5',
		input: ':::center\n居中内容\n:::',
		contains: ['居中内容'],
		notContains: ['style=']
	},
	// ── Image tail attributes (spec 2 #7) ──
	{
		// spec 2 #7: `{` must be preceded by whitespace — the glued form stays literal
		id: 'l2-image-tail-whitespace-required',
		spec: '§2',
		input: '![a](https://example.com/a.png){width=480}',
		contains: ['{width=480}'],
		notContains: ['width="480"']
	},
	{
		id: 'l2-image-tail-size',
		spec: '§2',
		input: '![a](https://example.com/a.png) {width=480 height=320}',
		contains: ['<img', 'width="480"', 'height="320"'],
		notContains: ['{width']
	},
	{
		id: 'l2-image-tail-type-consumed',
		spec: '§2',
		input: '![a](https://example.com/a.png) {type=image}',
		contains: ['<img'],
		notContains: ['{type', 'type="image"']
	},
	{
		id: 'l2-image-tail-unknown-key-ignored',
		spec: '§2',
		input: '![a](https://example.com/a.png) {width=480 bogus=1}',
		contains: ['width="480"'],
		notContains: ['bogus']
	},
	// ── Image float layout (opt-in text wrap) ──
	{
		id: 'l2-image-float-layout',
		spec: '§2 image tail extension',
		input: '![a](https://example.com/a.png) {layout=float-right width=33%}',
		contains: ['data-layout="float-right"', 'data-width="33%"'],
		// Space-prefixed: `data-width="33%"` contains the bare substring.
		notContains: [' width="33%"']
	},
	{
		id: 'l2-image-float-layout-default-width',
		spec: '§2 image tail extension',
		input: '![a](https://example.com/a.png) {layout=float-left}',
		contains: ['data-layout="float-left"', 'data-width="33%"']
	},
	{
		id: 'l2-image-float-layout-invalid',
		spec: '§2 image tail extension',
		input: '![a](https://example.com/a.png) {layout=center width=101%}',
		contains: ['<img'],
		notContains: ['data-layout', 'data-width']
	},
	{
		// Review Focus 2: a pixel width cannot coexist with a layout; the layout
		// default width wins and the pixel attribute is not emitted.
		id: 'l2-image-float-layout-ignores-pixel-width',
		spec: '§2 image tail extension',
		input: '![a](https://example.com/a.png) {layout=float-right width=480}',
		contains: ['data-layout="float-right"', 'data-width="33%"'],
		notContains: ['width="480"']
	},
	{
		// Review Focus 1: a percent width without a layout must not become a
		// (possibly invalid) img width attribute.
		id: 'l2-image-percent-width-requires-layout',
		spec: '§2 image tail extension',
		input: '![a](https://example.com/a.png) {width=33%}',
		contains: ['<img'],
		notContains: ['data-layout', 'data-width', 'width="33%"']
	},
	{
		// Review Focus 6: an inline image cannot be wrapped by the editor; the
		// published side must agree instead of floating it silently.
		id: 'l2-image-layout-inline-ignored',
		spec: '§2 image tail extension',
		input: '文字 ![a](https://example.com/a.png) {layout=float-right width=33%} 结尾',
		contains: ['结尾'],
		notContains: ['data-layout', 'data-width', 'width="33%"']
	},
	{
		// Review Focus 6: a link anchor is inline-block (a BFC), so a float inside
		// it could never escape; ignore the layout instead.
		id: 'l2-image-layout-linked-ignored',
		spec: '§2 image tail extension',
		input: '[![a](https://example.com/a.png) {layout=float-right width=33%}](https://example.com)',
		contains: ['href="https://example.com"'],
		notContains: ['data-layout', 'data-width']
	},
	{
		// Review Focus 4/6: the editor imports images inside list items and
		// blockquotes as inline nodes, so the published side must not float them.
		id: 'l2-image-layout-list-item-ignored',
		spec: '§2 image tail extension',
		input: '- ![a](https://example.com/a.png) {layout=float-right width=33%}',
		contains: ['<li', 'alt="a"'],
		notContains: ['data-layout', 'data-width']
	},
	{
		id: 'l2-image-layout-blockquote-ignored',
		spec: '§2 image tail extension',
		input: '> ![a](https://example.com/a.png) {layout=float-left width=33%}',
		contains: ['<blockquote', 'alt="a"'],
		notContains: ['data-layout', 'data-width']
	},
	// ── Heading id / slug / anchors (spec 3.6) ──
	{
		id: 'l2-heading-custom-id',
		spec: '§3.6',
		input: '## 标题 {#custom-id}',
		contains: ['<h2 id="custom-id"', 'href="#custom-id"'],
		notContains: ['{#custom-id}']
	},
	{
		// a {#id} inside an inline element is not a heading tail (spec 3.6):
		// the link text must survive and the id falls back to the slug
		id: 'l2-heading-tail-inside-link-not-extracted',
		spec: '§3.6',
		input: '## A [b {#x}](https://example.com)',
		contains: ['b {#x}', 'href="https://example.com"', 'id="A-b-x"'],
		notContains: ['id="x"']
	},
	{
		id: 'l2-heading-tail-inside-code-not-extracted',
		spec: '§3.6',
		input: '## A `c {#x}`',
		contains: ['<code>c {#x}</code>'],
		notContains: ['id="x"']
	},
	{
		// setext headings are indistinguishable from ATX at the hast layer —
		// the tail is parsed here too (documented deviation, see the record)
		id: 'l2-heading-setext-tail-id-deviation',
		spec: '§3.6',
		input: '标题 {#sid}\n========',
		contains: ['id="sid"']
	},
	{
		id: 'l2-heading-empty-slug-fallback',
		spec: '§3.6',
		input: '## !!!',
		contains: ['id="section"', 'href="#section"']
	},
	{
		// five-digit sizes fail the pixel-count cap and stay unused
		id: 'l2-image-tail-width-cap',
		spec: '§2',
		input: '![a](https://example.com/a.png) {width=99999}',
		contains: ['<img'],
		notContains: ['width="99999"']
	},
	{
		id: 'l2-heading-no-space-stays-literal',
		spec: '§3.6',
		input: '## 标题{#id}',
		contains: ['{#id}'],
		notContains: ['id="id"']
	},
	{
		id: 'l2-heading-auto-slug',
		spec: '§3.6',
		input: '## Hello, World!',
		contains: ['id="Hello-World"']
	},
	{
		id: 'l2-heading-duplicate-suffix',
		spec: '§3.6',
		input: '## 标题\n\n## 标题',
		contains: ['id="标题"', 'id="标题-2"']
	},
	{
		id: 'l2-heading-id-url-encoded-href',
		spec: '§3.6',
		input: '## 中文标题',
		contains: ['id="中文标题"', 'href="#%E4%B8%AD%E6%96%87%E6%A0%87%E9%A2%98"']
	},

	// ── Footnotes: GFM semantics + anchors (spec 2 #3) ──
	{
		id: 'l1-footnote-numbering-by-reference-order',
		spec: '§2 #3',
		input: 'B[^b] A[^a]\n\n[^a]: A note\n[^b]: B note',
		// GFM numbers by first reference, not by definition order
		contains: [
			'href="#user-content-fn-b"',
			'id="user-content-fn-b"',
			'id="user-content-fn-a"',
			'aria-label="Back to reference 1"',
			'aria-label="Back to reference 2"'
		],
		notContains: ['user-content-user-content-']
	},
	{
		id: 'l1-footnote-duplicate-ref-multi-backref',
		spec: '§2 #3',
		input: 'One[^1] two[^1]\n\n[^1]: shared',
		contains: [
			'id="user-content-fnref-1"',
			'id="user-content-fnref-1-2"',
			'href="#user-content-fnref-1"',
			'href="#user-content-fnref-1-2"',
			'id="user-content-fn-1"'
		],
		notContains: ['user-content-user-content-']
	},
	{
		id: 'l1-footnote-missing-def-stays-literal',
		spec: '§5',
		input: 'No definition[^zz]',
		contains: ['[^zz]'],
		notContains: ['data-footnote-ref', 'data-footnotes']
	},
	{
		id: 'l1-footnote-label-describedby-resolves',
		spec: '§2 #3',
		input: 'Body[^1]\n\n[^1]: note text',
		contains: ['aria-describedby="Footnotes"', 'id="Footnotes"'],
		notContains: ['user-content-footnote-label', 'user-content-user-content-']
	},
	{
		id: 'l1-footnote-content-xss-stripped',
		spec: '§6',
		input: 'Body[^1]\n\n[^1]: <script>alert(1)</script>',
		contains: ['data-footnotes'],
		notContains: ['<script', 'alert']
	},
	{
		id: 'l2-footnote-inline-basic',
		spec: '§2 #3',
		input: '正文^[行内注释] 结束',
		contains: ['data-footnote-ref', 'id="user-content-fn-inline-1"', '行内注释'],
		notContains: ['^[']
	},
	{
		id: 'l2-footnote-inline-mixed-numbering',
		spec: '§2 #3',
		input: 'B[^b] 行内^[行内注] A[^a]\n\n[^a]: A note\n[^b]: B note',
		// GFM and inline notes share one reference-ordered numbering sequence
		contains: [
			'id="user-content-fn-b"',
			'id="user-content-fn-inline-1"',
			'id="user-content-fn-a"',
			'aria-label="Back to reference 1"',
			'aria-label="Back to reference 2"',
			'aria-label="Back to reference 3"'
		]
	},
	{
		id: 'l2-footnote-inline-markdown',
		spec: '§2 #3',
		input: 'x^[**粗体** 与 [链接](https://example.com)] y',
		contains: ['<strong>粗体</strong>', '<a href="https://example.com"', '链接']
	},
	{
		id: 'l2-footnote-inline-nested-brackets',
		spec: '§2 #3',
		input: 'a^[a [b] c]z',
		contains: ['a [b] c', 'data-footnote-ref']
	},
	{
		id: 'l2-footnote-inline-escape-literal',
		spec: '§4.4',
		input: '字面 \\^[x] 不解析',
		contains: ['^[x]'],
		notContains: ['data-footnote-ref']
	},
	{
		id: 'l2-footnote-inline-unclosed-literal',
		spec: '§5',
		input: '正文 ^[未闭合',
		contains: ['^[未闭合'],
		notContains: ['data-footnote-ref']
	},
	{
		id: 'l2-footnote-inline-empty-literal',
		spec: '§5',
		input: '前^[]后',
		contains: ['^[]'],
		notContains: ['data-footnote-ref']
	},
	{
		id: 'l2-footnote-inline-code-disabled',
		spec: '§4.2',
		input: '行内 `^[x]` 不解析',
		contains: ['<code>^[x]</code>'],
		notContains: ['data-footnote-ref']
	},
	{
		id: 'l2-footnote-inline-xss-stripped',
		spec: '§6',
		input: 'x^[<script>alert(1)</script>]',
		// inline-footnote bodies are re-parsed as inline markdown: raw HTML
		// survives only as escaped text, never as an element
		contains: ['data-footnotes', '&#x3C;script>'],
		notContains: ['<script', '<img', 'onerror']
	},

	// ── Front matter (spec 0 / 10) ──
	{
		id: 'l2-frontmatter-strips-block',
		spec: '§0',
		input: '---\nsyntax: l2\ntitle: 元数据标题\nspec: 1\n---\n\n正文段落',
		contains: ['<p>正文段落</p>'],
		notContains: ['syntax:', '元数据标题', '<hr']
	},
	{
		id: 'l2-frontmatter-title-not-rendered',
		spec: '§0',
		input: '---\ntitle: 只剥不显\n---\n\n正文',
		contains: ['正文'],
		notContains: ['只剥不显', '<hr']
	},
	{
		id: 'l2-frontmatter-invalid-syntax-still-stripped',
		spec: '§0+§5',
		input: '---\nsyntax: l9\ntitle: x\n---\n\n正文',
		contains: ['正文'],
		notContains: ['syntax:', 'title: x', '<hr']
	},
	{
		id: 'l2-frontmatter-crlf',
		spec: '§0',
		input: '---\r\nsyntax: l1\r\ntitle: x\r\n---\r\n\r\n正文',
		contains: ['正文'],
		notContains: ['syntax:']
	},
	{
		id: 'l2-frontmatter-empty-block',
		spec: '§0',
		input: '---\n---\n\n正文',
		contains: ['正文'],
		notContains: ['<hr']
	},
	{
		id: 'l5-frontmatter-unclosed-stays-content',
		spec: '§5',
		input: '---\n\n正文',
		contains: ['<hr', '正文']
	},
	{
		id: 'l5-frontmatter-not-at-start-stays-content',
		spec: '§5',
		input: '前言\n\n---\ntitle: x\n---',
		contains: ['<hr', 'title: x']
	},
	{
		id: 'l2-frontmatter-metadata-never-reaches-html',
		spec: '§6',
		input: '---\ntitle: "<script>alert(1)</script>"\n---\n\n正文',
		contains: ['正文'],
		notContains: ['<script', 'alert']
	}
];
