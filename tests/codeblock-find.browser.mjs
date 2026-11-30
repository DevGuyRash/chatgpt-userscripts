import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const require = createRequire(import.meta.url);
const script = process.env.CODEBLOCK_SCRIPT || fileURLToPath(new URL('../codeblock-tools.js', import.meta.url));
const sourcePage = 'https://codeblock.test/';
let browser;

before(async () => {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => { await browser?.close(); });

async function openBlock(t, source, lang = 'text') {
  const context = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/*', (route) => route.request().url() === sourcePage
    ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><article><pre><code></code></pre></article>' })
    : route.abort());
  await page.goto(sourcePage);
  await page.locator('code').evaluate((code, { source, lang }) => {
    code.className = `language-${lang}`;
    code.textContent = source;
  }, { source, lang });
  await page.addScriptTag({ path: join(dirname(require.resolve('diff/package.json')), 'dist/diff.min.js') });
  await page.addScriptTag({ path: join(dirname(require.resolve('@highlightjs/cdn-assets/package.json')), 'highlight.min.js') });
  await page.addScriptTag({ path: script });
  await page.locator('.vmcb-ln, .vmcb-dline').first().waitFor({ state: 'attached' });
  const input = page.getByPlaceholder('Find…');
  const marks = page.locator('mark.vmcb-highlight');
  const count = page.locator('.vmcb-count');
  const button = (name) => page.getByRole('button', { name, exact: true });
  const openFind = () => button('Find in code').click();
  const copy = async () => {
    await page.evaluate(() => navigator.clipboard.writeText('not copied'));
    await button('Copy current contents').click();
    await page.waitForFunction(async () => (await navigator.clipboard.readText()) !== 'not copied');
    return page.evaluate(() => navigator.clipboard.readText());
  };
  return { page, errors, input, marks, count, button, openFind, copy };
}

test('Find keeps highlights and exact multiline copy past the streaming delay', async (t) => {
  const source = 'def one():\n    return 1\n\ndef two():\n    return 2\n';
  const { page, errors, input, marks, count, openFind, copy } = await openBlock(t, source, 'python');
  assert.equal(await copy(), source);
  assert.equal(await page.locator('.hljs-keyword').count(), 4);
  await openFind();
  await input.fill('return');
  assert.equal(await count.textContent(), '1/2');
  // Search should not queue the normal 700 ms streaming rebuild.
  await page.waitForTimeout(950);
  assert.equal(await copy(), source);
  assert.deepEqual(await marks.allTextContents(), ['return', 'return']);
  assert.equal(await page.locator('.hljs-keyword').count(), 4);
  assert.deepEqual(errors, []);
});

test('Find respects line boundaries and navigates repeated matches in one text node', async (t) => {
  const source = 'alpha\nbeta\ngo go go\n';
  const { page, errors, input, marks, count, button, openFind, copy } = await openBlock(t, source);
  await openFind();
  await input.fill('habe');
  assert.equal(await count.textContent(), '0/0');
  assert.equal(await marks.count(), 0);
  await input.fill('go');
  assert.equal(await count.textContent(), '1/3');
  assert.deepEqual(await marks.allTextContents(), ['go', 'go', 'go']);
  await input.press('Enter');
  assert.equal(await count.textContent(), '2/3');
  await button('Previous match').click();
  assert.equal(await count.textContent(), '1/3');
  await button('Previous match').click();
  assert.equal(await count.textContent(), '3/3');
  await button('Next match').click();
  assert.equal(await count.textContent(), '1/3');
  const textNodes = () => page.locator('code').evaluate((code) => {
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let n = 0;
    while (walker.nextNode()) n++;
    return n;
  });
  const painted = await textNodes();
  for (let i = 0; i < 4; i++) {
    await input.press('Escape');
    assert.equal(await input.isVisible(), false);
    assert.equal(await marks.count(), 0);
    await openFind();
    assert.deepEqual(await marks.allTextContents(), ['go', 'go', 'go']);
  }
  assert.equal(await textNodes(), painted);
  await input.fill('');
  await input.press('Enter');
  assert.equal(await count.textContent(), '0/0');
  assert.equal(await marks.count(), 0);
  assert.equal(await copy(), source);
  assert.deepEqual(errors, []);
});

test('page edits queued before and during Find still settle and refresh results', async (t) => {
  const source = 'alpha\n\nbeta\n';
  const { page, errors, input, marks, count, openFind, copy } = await openBlock(t, source);
  await openFind();
  await page.evaluate(() => {
    const code = document.querySelector('code');
    const input = document.querySelector('.vmcb-searchbox input');
    code.append('beta queued\n');
    input.value = 'beta';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.vmcb-ln')].some((line) => line.textContent === 'beta queued'));
  assert.equal(await copy(), source + 'beta queued\n');
  assert.equal(await count.textContent(), '1/2');

  await input.evaluate((input) => {
    input.addEventListener('input', () => queueMicrotask(() => document.querySelector('code').append('beta during\n')), { once: true });
  });
  await input.fill('bet');
  await page.waitForFunction(() => [...document.querySelectorAll('.vmcb-ln')].some((line) => line.textContent === 'beta during'));
  assert.equal(await copy(), source + 'beta queued\nbeta during\n');
  assert.equal(await count.textContent(), '1/3');
  assert.deepEqual(await marks.allTextContents(), ['bet', 'bet', 'bet']);

  const replacement = 'new beta\n\nliteral text\n';
  await page.locator('code').evaluate((code, text) => { code.textContent = text; }, replacement);
  await page.waitForFunction(() => document.querySelector('.vmcb-ln')?.textContent === 'new beta');
  assert.equal(await copy(), replacement);
  assert.equal(await count.textContent(), '1/1');
  assert.deepEqual(await marks.allTextContents(), ['bet']);
  assert.deepEqual(errors, []);
});

test('Find preserves diff line styles, and leaving patch mode restores highlighted source', async (t) => {
  const source = 'def one():\n    return 2\n';
  const { page, errors, input, marks, count, button, openFind, copy } = await openBlock(t, source, 'python');
  await openFind();
  await input.fill('return');
  await button('Patch / Diff mode').click();
  await page.locator('.vmcb-modal textarea').fill('def one():\n    return 1\n');
  await button('Generate patch').click();
  await page.locator('.vmcb-modal').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.vmcb-diff-add').textContent(), '+    return 2');
  assert.equal(await page.locator('.vmcb-diff-del').textContent(), '-    return 1');
  assert.match(await copy(), /-    return 1\n\+    return 2/);
  assert.equal(await count.textContent(), '1/2');
  assert.deepEqual(await marks.allTextContents(), ['return', 'return']);
  await button('Reset (exit diff mode)').click();
  assert.equal(await copy(), source);
  assert.equal(await page.locator('.hljs-keyword').count(), 2);
  assert.equal(await count.textContent(), '1/1');
  assert.deepEqual(await marks.allTextContents(), ['return']);
  assert.deepEqual(errors, []);
});

test('the diff prefix controls retain styles and do not swallow adjacent page updates', async (t) => {
  const { page, errors, input, marks, count, button, openFind, copy } = await openBlock(t, '-before\n+after\n', 'diff');
  await openFind();
  await input.fill('after');
  const plus = button('Hide leading "+" (keep green highlights)');
  await button('Patch / Diff mode').hover();
  await plus.evaluate((plus) => {
    plus.addEventListener('click', () => document.querySelector('code').append(' context\n'), { once: true });
  });
  await plus.click();
  await page.waitForFunction(() => [...document.querySelectorAll('.vmcb-diff-ctx')].some((line) => line.textContent === ' context'));
  assert.equal(await page.locator('.vmcb-diff-add').textContent(), 'after');
  assert.equal(await count.textContent(), '1/1');
  assert.deepEqual(await marks.allTextContents(), ['after']);
  assert.equal(await copy(), '-before\nafter\n context\n');
  await button('Patch / Diff mode').hover();
  await plus.click();
  assert.equal(await copy(), '-before\n+after\n context\n');
  assert.deepEqual(errors, []);
});

test('a debounced source edit during the patch dialog does not repaint the generated preview', async (t) => {
  const source = 'def one():\n    return 2\n';
  const added = '    # arrived during dialog\n';
  const { page, errors, button, copy } = await openBlock(t, source, 'python');
  await button('Patch / Diff mode').click();
  await page.locator('.vmcb-modal textarea').fill('def one():\n    return 1\n');
  await button('Generate patch').evaluate(async (generate, text) => {
    document.querySelector('code').append(text);
    await Promise.resolve(); // Deliver the MutationObserver batch before generating the patch.
    generate.click();
  }, added);
  await page.locator('.vmcb-modal').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.vmcb-diff-add').count(), 2);
  await page.waitForTimeout(950);
  assert.match(await copy(), /\+    # arrived during dialog\n/);
  assert.equal(await page.locator('.vmcb-diff-add').count(), 2);
  await button('Reset (exit diff mode)').click();
  assert.equal(await copy(), source + added);
  assert.deepEqual(errors, []);
});
