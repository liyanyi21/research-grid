const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const Markdown = require('../plugin/content/reading-markdown.js');

function preview(text, options = {}) {
  const { document } = parseHTML('<html><body></body></html>');
  const container = document.body;
  container.append(Markdown.render(document, text, options));
  return container;
}

test('renders notes with multiple heading levels, paragraphs, lists and quotes', () => {
  const view = preview('# 自己的标题\r\n正文第一行\r\n另一行\r\n\r\n## 研究设计 ##\n- 项目 **一**\n- 项目 *二*\n3. 观察\n4. 复核\n> 引用\n>\n> 含 `变量` 的解释\n---\n###### 结尾');
  assert.deepEqual([...view.children].map(el => el.localName), ['h1', 'p', 'h2', 'ul', 'ol', 'blockquote', 'hr', 'h6']);
  assert.equal(view.firstElementChild.textContent, '自己的标题');
  assert.equal(view.querySelector('h2').textContent, '研究设计');
  assert.equal(view.querySelector('p').innerHTML, '正文第一行<br>另一行');
  assert.equal(view.querySelector('ul strong').textContent, '一');
  assert.equal(view.querySelector('ul em').textContent, '二');
  assert.equal(view.querySelector('ol').getAttribute('start'), '3');
  assert.equal(view.querySelectorAll('blockquote p').length, 2);
  assert.equal(view.querySelector('blockquote code').textContent, '变量');
});

test('renders styled phrases, escapes, unmatched syntax, code spans and fences', () => {
  const tick = '`';
  const sample = ['__强调__，***粗斜体***，**含 *重点* 的句子**', '字段 snake_case_name，\\*按原样\\*，*未结束',
    '~~~md', '### 保持原样', Markdown.marker('C1'), '~~~~', '在 ' + tick.repeat(2) + ' ' + tick + 'a' + tick + ' ' + tick.repeat(2) + ' 中'];
  const body = preview(sample.join('\n'));
  assert.equal(body.querySelector('strong em').textContent, '粗斜体');
  assert.equal(body.querySelectorAll('strong')[2].outerHTML, '<strong>含 <em>重点</em> 的句子</strong>');
  assert.match(body.querySelector('p').textContent, /snake_case_name，\*按原样\*，\*未结束/);
  assert.equal(body.querySelector('pre code').textContent, '### 保持原样\n' + Markdown.marker('C1'));
  assert.equal(body.lastElementChild.querySelector('code').textContent, '`a`');
  assert.equal(body.querySelector('.rg-note-missing-excerpt'), null);
  assert.equal(preview('```\nend of file').querySelector('pre code').textContent, 'end of file');
});

test('resolves only this paper’s excerpts and distinguishes inline from block placement', () => {
  const { document } = parseHTML('<html><body></body></html>');
  const card = { id: 'A2X4', text: '选中的原句', pageIndex: 5 };
  const second = { id: 'B2Y5', text: '另一句', pageLabel: 'ix' };
  const calls = [];
  const body = document.body;
  body.append(Markdown.render(document, [
    '# 我的方法', Markdown.marker(card.id), '我将' + Markdown.marker(second.id) + '放在句子里。',
    Markdown.marker('REMOVED'), '`' + Markdown.marker(card.id) + '`', '\\' + Markdown.marker(card.id),
  ].join('\n'), { excerpts: [card, second], renderExcerpt(excerpt, { inline }) {
    calls.push([excerpt.id, inline]); const node = document.createElement(inline ? 'button' : 'article');
    node.textContent = excerpt.text; return node;
  } }));
  assert.deepEqual(calls, [['A2X4', false], ['B2Y5', true]]);
  assert.equal(body.children[1].localName, 'article');
  assert.equal(body.querySelector('p button').textContent, second.text);
  assert.equal(body.querySelector('.rg-note-missing-excerpt').textContent, '找不到这条摘录');
  assert.equal(body.querySelector('code').textContent, Markdown.marker(card.id));
  assert.ok(body.lastElementChild.textContent.endsWith(Markdown.marker(card.id)));
  assert.equal(preview(Markdown.marker(second.id), { excerpts: [second] }).textContent, '另一句（第 ix 页）');
});

test('Markdown, URLs and pasted HTML stay inert; excerpts cannot introduce HTML either', () => {
  const card = { id: 'A()<>', text: '<img src="/x" onerror=alert(1)>' };
  const payload = [
    '# <svg/onload=alert(1)>', Markdown.marker(card.id),
    '[evil](javascript:alert(1))', '![pixel](https://example.com/tracker.png)', '[外链](https://example.org)',
    '字面链接 [非摘录](researchgrid://other)', '[损坏](researchgrid:excerpt/%EF)',
  ].join('\n');
  const view = preview(payload, { excerpts: [card] });
  assert.equal(view.querySelector('svg,img,iframe,script,a,[src],[href]'), null);
  assert.match(view.textContent, /tracker\.png/);
  assert.equal(view.querySelector('blockquote').textContent, card.text);
  assert.equal(view.querySelector('.rg-note-missing-excerpt').textContent, '找不到这条摘录');
  assert.equal(preview(' \n  ').children.length, 0);
  assert.throws(() => Markdown.marker(''), /标识/);
});
