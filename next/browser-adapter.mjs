import path from 'node:path';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { chromium } from 'playwright-core';
import { dataDir } from '../skill/postgen/scripts/profile.mjs';
import { bodyBlocks, blockDifference, headingOccurrence, tistoryHtml } from '../skill/postgen/scripts/body-structure.mjs';
import { leaveDialogsToUser, markAutomationPage } from './browser-dialogs.mjs';
import { fillSocialComposer, socialSignedIn } from './social-composer.mjs';
import { SOCIAL_HOSTS, isSocialChannel } from '../skill/postgen/scripts/channel-rules.mjs';
import { validatedImageUploadPath } from './images.mjs';

const sessions = new Map();
let attachedEdge = null;
const profileRoot = () => path.join(process.env.POSTGEN_NEXT_DIR || path.join(dataDir(), 'next'), 'browser-profiles');
const channels = {
  naver: hostname => hostname === 'blog.naver.com' || hostname.endsWith('.blog.naver.com'),
  tistory: hostname => hostname === 'tistory.com' || hostname.endsWith('.tistory.com'),
  ...Object.fromEntries(Object.entries(SOCIAL_HOSTS).map(([channel, hosts]) => [channel, hostname => hosts.includes(hostname)]))
};
export function edgeCdpEndpoint(value) {
  if (value === 'msedge') return value;
  let url;
  try { url = new URL(value); } catch { throw new Error('Edge CDP endpoint must be msedge or a loopback HTTP URL'); }
  const port = Number(url.port);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || !Number.isInteger(port) || port < 1 || port > 65535 || url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Edge CDP endpoint must use a local HTTP port');
  return url.origin;
}
export async function connectExistingEdge(value, connect = (endpoint, options) => chromium.connectOverCDP(endpoint, options), readVersion = async endpoint => {
  const response = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Browser debugging endpoint is unavailable');
  return response.json();
}) {
  const endpoint = edgeCdpEndpoint(value);
  if (endpoint !== 'msedge') {
    let version;
    try { version = await readVersion(endpoint); } catch { throw new Error('포스팅용 크롬에 연결할 수 없습니다. 등록 작업을 다시 시작하고 next/README.md의 포스팅용 크롬 연결 안내를 확인하세요.'); }
    // Edge or Chrome only: a dedicated Chrome profile started with --remote-debugging-port does not ask for approval per connection.
    if (typeof version?.Browser !== 'string' || !/^(Edg|Chrome)\//.test(version.Browser)) throw new Error('The local debugging endpoint is not Microsoft Edge or Google Chrome');
  }
  const browser = await connect(endpoint, { timeout: endpoint === 'msedge' ? 60000 : 10000, noDefaults: true, isLocal: true });
  const context = browser.contexts()[0];
  if (!context) throw new Error('The connected browser has no default profile');
  // Dialogs in tabs outside this automation belong to the user.
  leaveDialogsToUser(context);
  return { browser, context };
}
// Reuse a connection the caller already holds so Edge does not ask for debugging approval again.
export function adoptExistingEdge(connection) {
  if (!connection?.browser?.isConnected() || !connection.context) throw new Error('Edge connection is not active');
  attachedEdge = connection;
}
async function sharedExistingEdge(endpoint) {
  if (attachedEdge?.browser.isConnected()) return attachedEdge;
  attachedEdge = await connectExistingEdge(endpoint);
  return attachedEdge;
}
async function waitForNaverEditor(page, handle, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = page.frames().find(item => item.name() === 'mainFrame');
    if (frame && new URL(frame.url()).searchParams.get('blogId') === handle) return true;
    await page.waitForTimeout(250);
  }
  return false;
}
function unique(page, selector, label) {
  if (typeof selector !== 'string' || !selector.trim() || selector.length > 300) throw new Error(`Missing ${label} selector`);
  return page.locator(selector);
}
async function one(locator, label) { if (await locator.count() !== 1) throw new Error(`${label} field is not unique`); return locator; }
// Chrome stops rendering hidden tabs, so editor clicks stall when the user switches to the review tab mid-input.
export async function focusEditor(page) { await page.bringToFront().catch(() => {}); }
// Run one automation step with the editor tab in front and tag any failure with the step name.
export async function stage(label, page, action) {
  await focusEditor(page);
  try { return await action(); }
  catch (error) {
    const tagged = error instanceof Error ? error : new Error(String(error));
    if (!tagged.stage) { tagged.stage = label; tagged.message = `[${label}] ${tagged.message}`; }
    throw tagged;
  }
}

export async function fillEditorPage(page, mapping, job) {
  if (!job?.draft || !mapping) throw new Error('Draft and editor mapping required');
  const account = await one(unique(page, mapping.accountSelector, 'account'), 'Account');
  const visibleAccount = (await account.innerText()).trim();
  if (visibleAccount !== job.accountHandle) throw new Error(`Editor account mismatch: ${visibleAccount}`);
  const title = await one(unique(page, mapping.titleSelector, 'title'), 'Title');
  const body = await one(unique(page, mapping.bodySelector, 'body'), 'Body');
  await title.fill(job.draft.title);
  await body.fill(job.draft.body);
  if (job.draft.images.length) {
    if (!Array.isArray(mapping.imageSlots) || mapping.imageSlots.length !== job.draft.images.length) throw new Error('Every image needs a verified insertion slot');
    for (let index = 0; index < job.draft.images.length; index++) {
      const image = job.draft.images[index], slot = mapping.imageSlots[index];
      if (!image.generatedPath || !slot?.fileInputSelector || !slot?.renderedImageSelector || !slot?.paragraphSelector || slot.afterParagraph !== image.afterParagraph || !Number.isInteger(image.afterParagraph) || image.afterParagraph < 1) throw new Error('Image file and paragraph placement mapping required');
      const fileInput = await one(unique(page, slot.fileInputSelector, 'image input'), 'Image input');
      if (await page.locator(slot.paragraphSelector).count() < image.afterParagraph) throw new Error('Image target paragraph unavailable');
      const before = await page.locator(slot.renderedImageSelector).count();
      if (before !== 0) throw new Error('Image slot already contains an image');
      await fileInput.setInputFiles(await validatedImageUploadPath(image.generatedPath));
      await page.locator(slot.renderedImageSelector).waitFor({ state: 'visible', timeout: 30_000 });
      const after = await page.locator(slot.renderedImageSelector).count();
      if (after !== 1) throw new Error('Image placement could not be verified');
      const rendered = page.locator(slot.renderedImageSelector);
      const placement = await rendered.evaluate((node, target) => {
        const paragraphs = [...document.querySelectorAll(target.paragraphSelector)];
        const current = paragraphs[target.afterParagraph - 1], next = paragraphs[target.afterParagraph];
        if (!current || !(current.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
        return !next || Boolean(node.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING);
      }, { paragraphSelector: slot.paragraphSelector, afterParagraph: image.afterParagraph });
      if (!placement) throw new Error('Image appeared outside the approved paragraph position');
    }
  }
  const actualTitle = await title.inputValue().catch(() => title.innerText());
  const actualBody = await body.inputValue().catch(() => body.innerText());
  if (actualTitle.trim() !== job.draft.title.trim() || actualBody.trim() !== job.draft.body.trim()) throw new Error('Editor readback differs from approved draft');
  return { editorUrl: page.url(), visibleAccount, title: actualTitle, body: actualBody, uploadedImages: job.draft.images.map(image => image.id), verification: 'browser-readback' };
}

export async function fillNativeEditorPage(page, job) {
  // X, LinkedIn, Instagram, Reddit: fill the composer only; the user presses the platform's post button.
  if (isSocialChannel(job.channel)) return stage('작성 창 입력', page, () => fillSocialComposer(page, job));
  if (job.channel === 'tistory') {
    await stage('편집기 확인', page, async () => {
      if (new URL(page.url()).hostname !== `${job.accountHandle}.tistory.com` || !page.url().includes('/manage/newpost')) throw new Error('Tistory editor account mismatch');
      const existingTitle = (await page.locator('#post-title-inp').inputValue()).trim();
      const existingBody = (await page.frameLocator('#editor-tistory_ifr').locator('#tinymce').innerText()).trim();
      if (existingTitle || existingBody) throw new Error('Tistory editor contains an existing draft; open a blank editor before automatic input');
    });
    const headings = job.draft.headings || [];
    const { title, body } = await stage('제목·본문 입력', page, async () => {
      await page.locator('#post-title-inp').fill(job.draft.title);
      await enterTistoryHtml(page, tistoryHtml(job.draft.body, headings));
      const title = await page.locator('#post-title-inp').inputValue();
      if (title.trim() !== job.draft.title.trim()) throw new Error('Tistory editor title readback differs');
      return { title, body: await verifyTistoryBody(page, job.draft.body, headings) };
    });
    const uploadedImages = await stage('이미지 업로드', page, async () => {
      const uploaded = await uploadTistoryImages(page, job.draft.images, bodyBlocks(job.draft.body, headings));
      await verifyTistoryBody(page, job.draft.body, headings);
      return uploaded;
    });
    return { editorUrl: page.url(), visibleAccount: job.accountHandle, title, body, uploadedImages, verification: 'browser-readback' };
  }
  if (job.channel === 'naver') {
    assertNaverBodyHasNoHashtags(job.draft.body, job.draft.tags || []);
    const frameInfo = page.frames().find(frame => frame.name() === 'mainFrame');
    const frame = page.frameLocator('iframe#mainFrame');
    const titleArea = frame.locator('.se-title-text .se-text-paragraph');
    await stage('편집기 확인', page, async () => {
      if (!frameInfo || new URL(frameInfo.url()).searchParams.get('blogId') !== job.accountHandle) throw new Error('Naver editor account mismatch');
      await titleArea.waitFor({ state: 'visible', timeout: 30_000 });
      // Naver offers to resume an autosaved draft; decline so input always starts from a blank editor.
      const resumePrompt = frame.locator('.se-popup-alert-confirm').filter({ hasText: '작성 중인 글이 있습니다' });
      if (await resumePrompt.isVisible().catch(() => false)) {
        await resumePrompt.locator('.se-popup-button-cancel').click();
        await resumePrompt.waitFor({ state: 'hidden', timeout: 5000 });
      }
      if (await titleArea.count() !== 1) throw new Error('Naver title field unavailable');
      const existingTitle = await readNaverTitle(page);
      const existingBody = await readNaverBody(page);
      const existingImages = await frame.locator('.se-image img.se-image-resource').count();
      if (existingTitle || existingBody || existingImages) throw new Error('Naver editor contains an existing draft; open a blank editor before automatic input');
    });
    await stage('제목 입력', page, async () => {
      await titleArea.click();
      await page.keyboard.insertText(job.draft.title);
    });
    const lines = job.draft.body.split('\n');
    await stage('본문 입력', page, async () => {
      const bodyArea = frame.locator('.se-component[data-a11y-title="본문"] .se-text-paragraph').first();
      await bodyArea.click();
      const bodyParagraphs = frame.locator('.se-component[data-a11y-title="본문"] .se-text-paragraph');
      for (const [index, line] of lines.entries()) {
        if (index) {
          await page.keyboard.press('Enter');
          // The editor occasionally drops an Enter while typing long bodies; re-press until the paragraph exists.
          for (let attempt = 0; attempt < 3 && await bodyParagraphs.count() < index + 1; attempt++) {
            await page.waitForTimeout(200);
            if (await bodyParagraphs.count() < index + 1) await page.keyboard.press('Enter');
          }
          if (await bodyParagraphs.count() < index + 1) throw new Error(`Naver editor dropped a line break before line ${index + 1}/${lines.length}`);
        }
        if (line) await page.keyboard.insertText(line);
      }
    });
    if (job.draft.headings?.length) await stage('소제목 서식', page, () => formatNaverHeadings(page, job.draft.headings, job.draft.body));
    const { title, body } = await stage('입력 내용 확인', page, async () => {
      const title = await readNaverTitle(page);
      const body = await readNaverBody(page);
      if (title !== job.draft.title.trim()) throw new Error('Naver editor title differs from approved draft');
      if (body !== job.draft.body.trim()) throw new Error(`Naver editor body differs from approved draft (${firstLineDifference(body, job.draft.body.trim())})`);
      return { title, body };
    });
    const uploadedImages = await stage('이미지 업로드', page, async () => {
      const uploaded = await uploadNaverImages(page, job.draft.images);
      const afterUpload = await readNaverBody(page);
      if (naverTextLines(afterUpload) !== naverTextLines(body)) throw new Error('Naver text changed during image upload');
      return uploaded;
    });
    if (job.draft.headings?.length) await stage('소제목 최종 확인', page, () => verifyNaverHeadings(page, job.draft.headings, job.draft.body));
    return { editorUrl: frameInfo.url(), visibleAccount: job.accountHandle, title, body, uploadedImages, verification: 'browser-readback' };
  }
  throw new Error('Native channel editor adapter unavailable');
}

// Text blocks of the Tistory editor in document order: paragraphs, headings and list items.
// Image-only paragraphs and figures carry no text and are not blocks.
const TISTORY_BLOCKS = ':scope > p, :scope > h2, :scope > h3, :scope > h4, :scope > ul > li, :scope > ol > li';
export async function readTistoryBlocks(page) {
  return page.frameLocator('#editor-tistory_ifr').locator('#tinymce').evaluate((root, selector) => {
    const clean = text => text.replace(/\u00a0/g, ' ').trim();
    return [...root.querySelectorAll(selector)].map(node => {
      const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      let bold = '';
      while (walker.nextNode()) if (walker.currentNode.parentElement.closest('b, strong') && node.contains(walker.currentNode.parentElement.closest('b, strong'))) bold += walker.currentNode.textContent;
      const colored = [...node.querySelectorAll('[style]')].some(element => element.style.color) || Boolean(node.querySelector('font[color]'));
      return { tag: node.tagName.toLowerCase(), text: clean(node.textContent), bold: clean(bold), colored };
    }).filter(block => block.text);
  }, TISTORY_BLOCKS);
}
// The Tistory editor is TinyMCE; its HTML input keeps the headings, lists and emphasis that typing cannot.
async function enterTistoryHtml(page, html) {
  const entered = await page.evaluate(content => {
    const editor = window.tinymce?.get?.('editor-tistory') || window.tinymce?.activeEditor;
    if (!editor || typeof editor.setContent !== 'function') return false;
    editor.setContent(content);
    editor.undoManager?.add?.();
    editor.nodeChanged?.();
    editor.fire?.('change');
    return true;
  }, html);
  if (!entered) throw new Error('Tistory HTML input is unavailable (editor API not found); check the editor');
}
function expectedTistoryBlocks(body, headings) {
  return bodyBlocks(body, headings).map(({ tag, text, bold, colored }) => ({ tag, text, bold: bold.trim(), colored }));
}
async function verifyTistoryBody(page, body, headings) {
  const difference = blockDifference(await readTistoryBlocks(page), expectedTistoryBlocks(body, headings));
  if (difference) throw new Error(`Tistory editor body differs from approved draft (${difference})`);
  return body.trim();
}
// Returns the approved body when the editor holds exactly its formatted blocks, otherwise the editor text.
async function readTistoryBody(page, approvedBody = null, headings = []) {
  const actual = await readTistoryBlocks(page);
  if (approvedBody && !blockDifference(actual, expectedTistoryBlocks(approvedBody, headings))) return approvedBody.trim();
  return actual.map(block => block.text).join('\n');
}

async function naverParagraphTexts(page, selector) {
  return page.frameLocator('iframe#mainFrame').locator(selector).evaluateAll(paragraphs => paragraphs.map(paragraph => [...paragraph.querySelectorAll('.__se-node')].map(node => node.textContent).join('')));
}

async function readNaverTitle(page) { return (await naverParagraphTexts(page, '.se-title-text .se-text-paragraph')).join('').trim(); }
async function readNaverBody(page) { return (await naverParagraphTexts(page, '.se-component[data-a11y-title="본문"] .se-text-paragraph')).map(text => text.trim()).join('\n').trim(); }
export function firstLineDifference(actual, expected) {
  const a = actual.split('\n'), e = expected.split('\n');
  const index = e.findIndex((line, i) => a[i]?.trim() !== line.trim());
  const line = index < 0 ? e.length + 1 : index + 1;
  return `first difference at line ${line}; editor ${a.length} lines, approved ${e.length} lines`;
}
function naverTextLines(text) { return text.replace(/\r\n/g, '\n').split('\n').map(line => line.trim()).filter(Boolean).join('\n'); }
async function selectNaverParagraph(paragraph, endOnly = false) {
  await paragraph.click();
  await paragraph.evaluate((node, collapse) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    if (collapse) range.collapse(false);
    const selection = node.ownerDocument.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }, endOnly);
}
// A table of contents repeats heading text, so pick the occurrence the approved body marks as the heading.
async function exactNaverBodyParagraph(page, heading, body, headings) {
  const selector = '.se-component[data-a11y-title="본문"] .se-text-paragraph';
  const texts = await naverParagraphTexts(page, selector);
  const matches = texts.flatMap((text, index) => text.trim() === heading ? [index] : []);
  const occurrence = body ? headingOccurrence(body, headings, heading) : { index: 0, total: 1 };
  if (!occurrence || matches.length !== occurrence.total) throw new Error(`Naver heading missing or ambiguous: ${heading} (matches=${matches.length}, paragraphs=${texts.length})`);
  return page.frameLocator('iframe#mainFrame').locator(selector).nth(matches[occurrence.index]);
}
async function verifyNaverHeadings(page, headings, body = null) {
  const frame = page.frameLocator('iframe#mainFrame');
  for (const heading of headings) {
    const paragraph = await exactNaverBodyParagraph(page, heading, body, headings);
    await selectNaverParagraph(paragraph);
    // The toolbar label updates a moment after selection (slower right after an image upload); poll before judging.
    const sizeButton = frame.locator('.se-property-toolbar-label-select-button.se-font-size-code-toolbar-button');
    let sizeLabel = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      sizeLabel = (await sizeButton.innerText().catch(() => '')).trim();
      if (sizeLabel.startsWith('24')) break;
      await page.waitForTimeout(200);
    }
    const styles = await paragraph.evaluate(node => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      const values = [];
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        const style = getComputedStyle(walker.currentNode.parentElement);
        values.push({ weight: Number(style.fontWeight) || (style.fontWeight === 'bold' ? 700 : 400) });
      }
      return values;
    });
    if (!sizeLabel.startsWith('24') || !styles.length || styles.some(style => style.weight < 600)) throw new Error(`Naver heading is not size 24 bold: ${heading}`);
  }
}
async function formatNaverHeadings(page, headings, body = null) {
  const frame = page.frameLocator('iframe#mainFrame');
  for (const heading of headings) {
    await focusEditor(page);
    const paragraph = await exactNaverBodyParagraph(page, heading, body, headings);
    // SmartEditor ignores DOM ranges set by script; select with the keyboard so the editor registers it.
    await paragraph.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+Home');
    await frame.locator('.se-property-toolbar-label-select-button.se-font-size-code-toolbar-button').click();
    const size = frame.locator('.se-toolbar-option-font-size-code-fs24-button').filter({ visible: true }).first();
    await size.waitFor({ state: 'visible', timeout: 5000 }).catch(() => { throw new Error('Naver size 24 option is unavailable'); });
    await size.click();
    await page.keyboard.press('Control+b');
  }
  await verifyNaverHeadings(page, headings, body);
}

export async function uploadNaverImages(page, images) {
  const frame = page.frameLocator('iframe#mainFrame');
  const uploaded = [];
  for (const image of images.slice().sort((a,b) => a.afterParagraph - b.afterParagraph)) {
    if (!image.generatedPath || !fs.existsSync(image.generatedPath) || !Number.isInteger(image.afterParagraph) || image.afterParagraph < 1) throw new Error('Approved image file and paragraph position required');
    await focusEditor(page);
    const paragraphSelector = '.se-component[data-a11y-title="본문"] .se-text-paragraph';
    const paragraphs = frame.locator(paragraphSelector);
    const nonemptyIndexes = (await naverParagraphTexts(page, paragraphSelector)).flatMap((text, index) => text.trim() ? [index] : []);
    if (nonemptyIndexes.length < image.afterParagraph) throw new Error('Naver target paragraph unavailable');
    const before = new Set(await frame.locator('.se-image img.se-image-resource').evaluateAll(elements => elements.map(element => element.getAttribute('src'))));
    // SmartEditor only honours real clicks, so click just past the paragraph's last character to put the caret at its end.
    const target = paragraphs.nth(nonemptyIndexes[image.afterParagraph - 1]);
    const endPoint = await target.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
      const last = rects.at(-1), box = node.getBoundingClientRect();
      return last && { x: Math.min(last.right - box.left + 2, box.width - 1), y: last.top + last.height / 2 - box.top };
    });
    if (!endPoint) throw new Error('Naver target paragraph has no visible text');
    await target.click({ position: endPoint });
    await page.keyboard.press('End');
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await frame.getByRole('button', { name: '사진 추가' }).click();
    await (await chooser).setFiles(await validatedImageUploadPath(image.generatedPath));
    let newSources = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      newSources = (await frame.locator('.se-image img.se-image-resource').evaluateAll(elements => elements.map(element => element.getAttribute('src')))).filter(source => source && !before.has(source) && /^https:\/\/blogfiles\.pstatic\.net\//.test(source));
      if (newSources.length === 1) break;
      await page.waitForTimeout(500);
    }
    if (newSources.length !== 1) throw new Error('Naver image upload could not be verified');
    const position = await frame.locator('.se-image img.se-image-resource').evaluateAll((elements, args) => {
      const node = elements.find(element => element.getAttribute('src') === args.source);
      const paragraphs = [...document.querySelectorAll('.se-component[data-a11y-title="본문"] .se-text-paragraph')].filter(element => [...element.querySelectorAll('.__se-node')].some(node => node.textContent.trim()));
      const before = paragraphs[args.afterParagraph - 1], after = paragraphs[args.afterParagraph];
      return !!node && !!before && Boolean(before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) && (!after || Boolean(node.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING));
    }, { source: newSources[0], afterParagraph: image.afterParagraph });
    if (!position) throw new Error('Naver image is outside its approved paragraph position');
    uploaded.push(image.id);
  }
  return uploaded;
}

// afterParagraph N counts text blocks (paragraphs, headings, list items), one per non-empty body line.
export async function uploadTistoryImages(page, images, expectedBlocks = null) {
  const frame = page.frameLocator('#editor-tistory_ifr');
  const blockSelector = TISTORY_BLOCKS.replaceAll(':scope', '#tinymce');
  const uploaded = [];
  for (const image of images.slice().sort((a,b) => a.afterParagraph - b.afterParagraph)) {
    if (!image.generatedPath || !fs.existsSync(image.generatedPath) || !Number.isInteger(image.afterParagraph) || image.afterParagraph < 1) throw new Error('Approved image file and paragraph position required');
    if (expectedBlocks?.[image.afterParagraph - 1]?.tag === 'li') throw new Error(`Tistory image ${image.id} would go inside a list; move it after a paragraph or subheading`);
    const paragraphs = frame.locator(blockSelector).filter({ hasText: /\S/ });
    if (await paragraphs.count() < image.afterParagraph) throw new Error('Tistory target paragraph unavailable');
    const before = new Set(await frame.locator('#tinymce img').evaluateAll(elements => elements.map(element => element.getAttribute('src'))));
    const target = paragraphs.nth(image.afterParagraph - 1);
    // A real click just past the last character of the last line (as for Naver), then the caret is set explicitly.
    const endPoint = await target.evaluate(node => {
      const range = node.ownerDocument.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
      const last = rects.at(-1), box = node.getBoundingClientRect();
      return last ? { x: Math.max(1, Math.min(last.right - box.left + 2, box.width - 1)), y: last.top + last.height / 2 - box.top } : null;
    });
    await target.click(endPoint ? { position: endPoint } : undefined);
    // The editor inserts the image at the caret. A long paragraph wraps, so End only reached the end of the clicked
    // line and the image split the paragraph. Put the caret at the very end of the block instead: through TinyMCE's
    // own selection when the page has it (it keeps that selection while the toolbar is used), otherwise a DOM range.
    const placed = await target.evaluate(element => {
      const editor = element.ownerDocument.defaultView.parent?.tinymce?.activeEditor;
      if (editor?.selection && editor.getBody?.()?.contains(element)) { editor.selection.select(element, true); editor.selection.collapse(false); return true; }
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      range.collapse(false);
      const selection = element.ownerDocument.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      return selection.rangeCount === 1;
    });
    if (!placed) throw new Error('Tistory caret could not be placed at the end of the target paragraph');
    await page.locator('#mceu_0-open').click();
    const chooser = page.waitForEvent('filechooser', { timeout: 10_000 });
    await page.locator('#attach-image').click();
    await (await chooser).setFiles(await validatedImageUploadPath(image.generatedPath));
    let newSources = [];
    for (let attempt = 0; attempt < 60; attempt++) {
      newSources = (await frame.locator('#tinymce img').evaluateAll(elements => elements.map(element => element.getAttribute('src')))).filter(source => source && !before.has(source) && /^https:\/\/blog\.kakaocdn\.net\//.test(source));
      if (newSources.length === 1) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (newSources.length !== 1) throw new Error('Tistory image upload could not be verified');
    const position = await frame.locator('#tinymce img').evaluateAll((elements, args) => {
      const imageNode = elements.find(element => element.getAttribute('src') === args.source);
      const paragraphs = [...document.querySelectorAll(args.blockSelector)].filter(element => element.textContent.trim());
      const before = paragraphs[args.afterParagraph - 1], after = paragraphs[args.afterParagraph];
      if (!imageNode || !before) return false;
      // An image inside the target block counts only at its end: text after it means the paragraph was split.
      if (before.contains(imageNode)) {
        const rest = imageNode.ownerDocument.createRange();
        rest.setStartAfter(imageNode);
        rest.setEnd(before, before.childNodes.length);
        if (rest.toString().trim()) return false;
      } else if (!(before.compareDocumentPosition(imageNode) & Node.DOCUMENT_POSITION_FOLLOWING)) return false;
      return !after || Boolean(imageNode.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING);
    }, { source: newSources[0], afterParagraph: image.afterParagraph, blockSelector });
    if (!position) throw new Error('Tistory image is outside its approved paragraph position');
    uploaded.push(image.id);
  }
  return uploaded;
}

export async function openEditor(job, editorUrl, mapping = null) {
  const url = new URL(editorUrl);
  const allowed = channels[job.channel];
  if (!allowed || url.protocol !== 'https:' || !allowed(url.hostname)) throw new Error('Editor URL is not allowed for this channel');
  // A republish can revisit the same account while its previous editor context is still open.
  // Close only this job's old editor before launching the persistent profile again.
  for (const [id, session] of sessions) {
    if (session.jobId !== job.id) continue;
    if (session.attached) await session.page.close();
    else await session.context.close();
    sessions.delete(id);
  }
  const cdpEndpoint = process.env.POSTGEN_BROWSER_CDP_ENDPOINT || process.env.POSTGEN_EDGE_CDP_ENDPOINT;
  const attached = Boolean(cdpEndpoint);
  const { context } = attached
    ? await sharedExistingEdge(cdpEndpoint)
    : { context: await chromium.launchPersistentContext(path.join(profileRoot(), job.accountId), { channel: 'msedge', headless: false, acceptDownloads: false }) };
  let sessionId;
  try {
    const page = markAutomationPage(attached ? await context.newPage() : context.pages()[0] || await context.newPage());
    await page.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    sessionId = crypto.randomUUID();
    sessions.set(sessionId, { context, page, attached, mapping, editorUrl: url.toString(), jobId: job.id, channel: job.channel, accountHandle: job.accountHandle });
    const loginMessage = attached ? 'Sign in in the connected browser tab, then resume preparation' : 'Sign in in the opened PostGen Edge profile, then resume preparation';
    if (job.channel === 'naver' && !(await waitForNaverEditor(page, job.accountHandle, 5000))) return { sessionId, loginRequired: true, message: loginMessage };
    if (!allowed(new URL(page.url()).hostname)) return { sessionId, loginRequired: true, message: loginMessage };
    if (isSocialChannel(job.channel) && !(await socialSignedIn(page, job.channel))) return { sessionId, loginRequired: true, message: loginMessage };
    const editor = mapping ? await fillEditorPage(page, mapping, job) : await fillNativeEditorPage(page, job);
    if (!mapping && job.draft.images.length && !isSocialChannel(job.channel)) sessions.get(sessionId).imageSources = await nativeImageSources(page, job.channel);
    if (!mapping) { sessions.get(sessionId).approvedBody = job.draft.body; sessions.get(sessionId).approvedHeadings = job.draft.headings || []; }
    return { sessionId, editor };
  } catch (error) { if (sessionId) sessions.delete(sessionId); if (!attached) await context.close(); throw error; }
}

export async function resumeEditorSession(sessionId, job) {
  const session = sessions.get(sessionId);
  if (!session || session.jobId !== job.id || session.accountHandle !== job.accountHandle) throw new Error('Unknown editor session');
  const naverReady = job.channel === 'naver' && await waitForNaverEditor(session.page, job.accountHandle, 5000);
  if (!naverReady) await session.page.goto(session.editorUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  if (job.channel === 'naver' && !(await waitForNaverEditor(session.page, job.accountHandle))) throw new Error('Naver editor did not open for the approved account');
  if (isSocialChannel(job.channel) && !(await socialSignedIn(session.page, job.channel))) throw new Error('Sign in to this channel in the posting Chrome, then resume preparation');
  const editor = session.mapping ? await fillEditorPage(session.page, session.mapping, job) : await fillNativeEditorPage(session.page, job);
  if (!session.mapping && job.draft.images.length && !isSocialChannel(job.channel)) session.imageSources = await nativeImageSources(session.page, job.channel);
  if (!session.mapping) { session.approvedBody = job.draft.body; session.approvedHeadings = job.draft.headings || []; }
  return { sessionId, editor };
}

async function nativeImageSources(page, channel) {
  if (channel === 'tistory') return page.frameLocator('#editor-tistory_ifr').locator('#tinymce img').evaluateAll(elements => elements.map(element => element.getAttribute('src')));
  return page.frameLocator('iframe#mainFrame').locator('.se-image img.se-image-resource').evaluateAll(elements => elements.map(element => element.getAttribute('src')));
}

export async function readEditorSession(sessionId) {
  const session = sessions.get(sessionId);
  if (!session) throw new Error('Unknown editor session');
  if (!session.mapping) {
    if (session.channel === 'tistory') return { editorUrl: session.page.url(), title: await session.page.locator('#post-title-inp').inputValue(), body: await readTistoryBody(session.page, session.approvedBody, session.approvedHeadings) };
    const actual = await readNaverBody(session.page);
    if (session.approvedHeadings?.length) await verifyNaverHeadings(session.page, session.approvedHeadings, session.approvedBody);
    const body = session.approvedBody && naverTextLines(actual) === naverTextLines(session.approvedBody) ? session.approvedBody : actual;
    return { editorUrl: session.page.frames().find(item => item.name() === 'mainFrame')?.url(), title: await readNaverTitle(session.page), body };
  }
  const title = await one(unique(session.page, session.mapping.titleSelector, 'title'), 'Title');
  const body = await one(unique(session.page, session.mapping.bodySelector, 'body'), 'Body');
  return { editorUrl: session.page.url(), title: await title.inputValue().catch(() => title.innerText()), body: await body.inputValue().catch(() => body.innerText()) };
}

export function seoulScheduleParts(at) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) throw new Error('Invalid publication time');
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(date).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return { year: Number(values.year), month: Number(values.month), day: Number(values.day), hour: values.hour, minute: values.minute };
}
function monthSteps(currentYear, currentMonth, target) {
  const steps = (target.year - currentYear) * 12 + target.month - currentMonth;
  if (steps < 0 || steps > 12) throw new Error('Publication date must be within the next 12 months');
  return steps;
}
// Labels of the publish panel's own tag controls. They are never registered tags.
// ISSUE-161: the live panel kept reading "태그 편집" as a tag after #55 because the
// label is not inside a <button>, so the label itself is excluded, whatever element holds it.
export const NAVER_TAG_CONTROL_LABELS = Object.freeze(['태그 편집']);
// ISSUE-261: since Naver's 2026-12-17 release each registered tag is
// <span id="tag-item-태그" class="tag__…" role="button" aria-label="태그"><span>#태그</span></span>.
// The chip itself is a role="button", so read these chips by ID and skip the generic text walk,
// which treats button text as a control label and would report no registered tags.
export const NAVER_TAG_CHIP = '[id^="tag-item-"]';
export async function naverTagItems(frame) {
  const chips = await frame.locator(NAVER_TAG_CHIP).evaluateAll(elements => elements.map(element => element.textContent.trim().replace(/^#/, '')).filter(Boolean));
  if (chips.length) return chips;
  // Read each DOM text node once: nested tag containers can contain the same node,
  // while two separate chips with the same text must remain two list entries.
  return frame.locator('[class*="tag"]').evaluateAll((elements, controlLabels) => {
    const values = [];
    const seenNodes = new Set();
    for (const element of elements) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (seenNodes.has(walker.currentNode)) continue;
        seenNodes.add(walker.currentNode);
        // The tag panel also contains controls such as "태그 편집". Their labels
        // and screen-reader-only (.blind) text are not registered tags, even when an ancestor has a tag class.
        // Neither are the autocomplete suggestions (role="listbox") shown while typing.
        if (walker.currentNode.parentElement?.closest('button, [role="button"], [role="listbox"], label, .blind')) continue;
        const value = walker.currentNode.nodeValue.trim().replace(/^#/, '');
        if (value && !controlLabels.includes(value)) values.push(value);
      }
    }
    return values;
  }, NAVER_TAG_CONTROL_LABELS);
}

async function recordNaverTagSnapshot(frame, point) {
  const tags = await naverTagItems(frame);
  console.info('Naver publish panel tags', JSON.stringify({ point, tags }));
  return tags;
}

export function assertNaverBodyHasNoHashtags(body, tags = []) {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const approvedLine = tags.map(tag => `#${tag}`).join(' ');
  if (approvedLine && lines[0] === approvedLine) lines.shift();
  if (/(^|[^\p{L}\p{N}_])#[\p{L}\p{N}_]+/u.test(lines.join('\n'))) throw new Error('Naver body contains an unapproved hashtag-like # pattern; remove or rewrite it before editor input');
}

export async function verifyNaverTags(frame, tags) {
  const registered = await naverTagItems(frame);
  if (registered.length !== tags.length || registered.some((tag, index) => tag !== tags[index])) {
    throw new Error(`Naver tags differ from approved draft (approved: ${tags.join(', ') || 'none'}; registered: ${registered.join(', ') || 'none'})`);
  }
  return registered;
}

async function waitForNaverTagsStable(frame, page, minimumMs = 0) {
  const started = Date.now();
  let previous = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = await naverTagItems(frame);
    if (previous && current.join('\u0000') === previous.join('\u0000') && Date.now() - started >= minimumMs) return current;
    previous = current;
    await page.waitForTimeout(100);
  }
  throw new Error(`Naver tags did not stabilize (registered: ${previous?.join(', ') || 'none'})`);
}

async function removeNaverDuplicateChip(frame, tag, occurrence) {
  return frame.locator('[class*="tag"]').evaluateAll((elements, { tag, occurrence }) => {
    const seen = new Set();
    const isDelete = control => /delete|remove|삭제|지우기/i.test(`${control.className} ${control.getAttribute('aria-label') || ''} ${control.getAttribute('title') || ''} ${control.textContent || ''}`);
    let index = 0;
    for (const element of elements) {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (seen.has(node)) continue;
        seen.add(node);
        if (node.parentElement?.closest('button, [role="button"], label, .blind')) continue;
        if (node.nodeValue.trim().replace(/^#/, '') !== tag) continue;
        if (index++ !== occurrence) continue;
        for (let chip = node.parentElement; chip && chip !== element.parentElement; chip = chip.parentElement) {
          if (!String(chip.className).includes('tag')) continue;
          const chipText = document.createTreeWalker(chip, NodeFilter.SHOW_TEXT);
          const labels = [];
          while (chipText.nextNode()) {
            const control = chipText.currentNode.parentElement?.closest('button, [role="button"], a');
            if (!control || !isDelete(control)) labels.push(chipText.currentNode.nodeValue.trim());
          }
          if (labels.filter(Boolean).join(' ').replace(/^#/, '') !== tag) continue;
          const controls = [...chip.querySelectorAll('button, [role="button"], a')].filter(isDelete);
          if (controls.length === 1) { controls[0].click(); return true; }
        }
        return false;
      }
    }
    return false;
  }, { tag, occurrence });
}

async function reconcileNaverTags(frame, page, tags, minimumMs = 0) {
  let registered = await waitForNaverTagsStable(frame, page, minimumMs);
  if (registered.some(tag => !tags.includes(tag))) return verifyNaverTags(frame, tags);
  for (let index = registered.length - 1; index >= 0; index--) {
    const tag = registered[index];
    if (registered.slice(0, index).includes(tag) && registered.filter(item => item === tag).length > tags.filter(item => item === tag).length) {
      const occurrence = registered.slice(0, index + 1).filter(item => item === tag).length - 1;
      if (!await removeNaverDuplicateChip(frame, tag, occurrence)) throw new Error(`Naver duplicate tag has no identifiable delete control (registered: ${registered.join(', ') || 'none'})`);
      registered = await waitForNaverTagsStable(frame, page);
    }
  }
  return verifyNaverTags(frame, tags);
}

export async function enterNaverTags(frame, page, tags) {
  const initial = await waitForNaverTagsStable(frame, page, 500);
  if (initial.some(tag => !tags.includes(tag))) return verifyNaverTags(frame, tags);
  const missing = tags.filter(tag => !initial.includes(tag));
  if (!missing.length) return reconcileNaverTags(frame, page, tags, 500);
  const candidates = [
    frame.locator('input[placeholder*="태그"]').filter({ visible: true }),
    frame.locator('input[aria-label*="태그"]').filter({ visible: true }),
    frame.locator('[class*="tag"] input').filter({ visible: true })
  ];
  const tagInput = await (async () => {
    for (const candidate of candidates) if (await candidate.count() === 1) return candidate;
    throw new Error('Naver tag field is unavailable or ambiguous; check the publish panel');
  })();
  for (const tag of missing) {
    // The editor may register a body hashtag after the first reading; never type a tag that is already there.
    if ((await naverTagItems(frame)).includes(tag)) continue;
    await tagInput.fill(tag);
    await tagInput.press('Enter');
    let found = false, registered = [], pending = '';
    for (let attempt = 0; attempt < 10; attempt++) {
      registered = await naverTagItems(frame);
      pending = (await tagInput.inputValue()).trim();
      if (registered.includes(tag) && !pending) { found = true; break; }
      await page.waitForTimeout(100);
    }
    // Naver rejects a duplicate and leaves its text in the field, where it looks like an extra last tag.
    if (!found && registered.includes(tag) && pending === tag) { await tagInput.fill(''); found = true; }
    if (!found) throw new Error(`Naver tag was not confirmed: ${tag} (registered: ${registered.join(', ') || 'none'}; left in field: ${pending || 'none'})`);
  }
  return reconcileNaverTags(frame, page, tags, 500);
}
// Tistory tag box: one visible tag input; registered tags are the text of its box (chips such as "#태그").
// An unknown or ambiguous layout stops before publishing instead of guessing.
async function tistoryTagInput(page, { required }) {
  for (const selector of ['#tagText', 'input[placeholder*="태그"]', 'input[aria-label*="태그"]']) {
    const candidate = page.locator(selector).filter({ visible: true });
    const count = await candidate.count();
    if (count === 1) return candidate;
    if (count > 1) throw new Error('Tistory tag field is ambiguous; check the editor');
  }
  if (required) throw new Error('Tistory tag field is unavailable; check the editor');
  return null;
}

// Real layout (checked 2026-11-25): .editor_tag > span.txt_tag > a "#태그" + a.btn_delete "태그 삭제", then
// span.inp_tag with the input and hidden sizing divs (one holds the placeholder text). Only the chip links count.
async function tistoryTagItems(input) {
  return input.evaluate(element => {
    const box = element.closest('.editor_tag');
    if (!box) throw new Error('Tistory tag box layout is unknown; check the editor');
    return [...box.querySelectorAll('.txt_tag')].map(chip => (chip.querySelector('a:not(.btn_delete)')?.textContent || '').trim().replace(/^#/, '')).filter(Boolean);
  });
}

export async function verifyTistoryTags(page, tags) {
  const input = await tistoryTagInput(page, { required: tags.length > 0 });
  const registered = input ? await tistoryTagItems(input) : [];
  const expected = new Set(tags);
  if (registered.length !== expected.size || registered.some(tag => !expected.has(tag))) {
    throw new Error(`Tistory tags differ from approved draft (approved: ${tags.join(', ') || 'none'}; registered: ${registered.join(', ') || 'none'})`);
  }
  return registered;
}

export async function enterTistoryTags(page, tags) {
  const input = await tistoryTagInput(page, { required: tags.length > 0 });
  if (!input) return [];
  const initial = await tistoryTagItems(input);
  if (initial.some(tag => !tags.includes(tag))) return verifyTistoryTags(page, tags);
  for (const tag of tags.filter(tag => !initial.includes(tag))) {
    await input.fill(tag);
    await input.press('Enter');
    let found = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      if ((await tistoryTagItems(input)).includes(tag) && !(await input.inputValue()).trim()) { found = true; break; }
      await page.waitForTimeout(100);
    }
    if (!found) throw new Error(`Tistory tag was not confirmed: ${tag}`);
  }
  return verifyTistoryTags(page, tags);
}

export async function configurePlatformReservation(page, channel, at, tags = []) {
  const target = seoulScheduleParts(at);
  if (dateTooSoon(at)) throw new Error('Publication time is too soon for safe reservation');
  if (channel === 'naver') {
    if (Number(target.minute) % 10 !== 0) throw new Error('Naver reservations use ten-minute increments');
    const frame = page.frameLocator('iframe#mainFrame');
    // exact: the header also has a "예약 발행 N건" button that opens the reservation list instead of the publish panel.
    await frame.getByRole('button', { name: '발행', exact: true }).first().click();
    await frame.locator('#open_public').check();
    await enterNaverTags(frame, page, tags);
    await recordNaverTagSnapshot(frame, 'after-tag-input');
    // The radio input sits under its styled label, which intercepts pointer events.
    await frame.locator('label[for="radio_time2"]').click();
    if (!(await frame.locator('#radio_time2').isChecked())) throw new Error('Naver reservation mode was not selected');
    const date = frame.locator('input[readonly].input_date__UwKAB');
    const current = (await date.inputValue()).match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
    if (!current) throw new Error('Naver reservation date unavailable');
    await date.click();
    for (let index = 0; index < monthSteps(Number(current[1]), Number(current[2]), target); index++) await frame.getByRole('button', { name: '다음 달' }).click();
    await frame.getByRole('button', { name: String(target.day), exact: true }).click();
    await frame.locator('select[title="예약 발행 시간 선택"]').selectOption(target.hour);
    await frame.locator('select[title="예약 발행 분 선택"]').selectOption(target.minute);
    const selected = await date.inputValue(), selectedParts = selected.match(/(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})/);
    if (!(await frame.locator('#open_public').isChecked()) || !(await frame.locator('#radio_time2').isChecked()) || !selectedParts || Number(selectedParts[1]) !== target.year || Number(selectedParts[2]) !== target.month || Number(selectedParts[3]) !== target.day || await frame.locator('select[title="예약 발행 시간 선택"]').inputValue() !== target.hour || await frame.locator('select[title="예약 발행 분 선택"]').inputValue() !== target.minute) throw new Error('Naver reservation readback differs');
    return { channel, publishAt: new Date(at).toISOString(), localDate: selected, hour: target.hour, minute: target.minute };
  }
  if (channel === 'tistory') {
    // Tags live under the editor, not in the publish layer; enter them before opening the layer.
    // The category is left untouched (empty) by user decision (2026-11-25).
    await enterTistoryTags(page, tags);
    await page.locator('#publish-layer-btn').click();
    await page.locator('#open20').check();
    await page.getByRole('button', { name: '예약', exact: true }).click();
    const date = page.getByRole('button', { name: /^\d{4}-\d{2}-\d{2}$/ });
    const current = (await date.innerText()).match(/(\d{4})-(\d{2})-(\d{2})/);
    if (!current) throw new Error('Tistory reservation date unavailable');
    await date.click();
    for (let index = 0; index < monthSteps(Number(current[1]), Number(current[2]), target); index++) await page.getByRole('button', { name: '다음날짜' }).click();
    await page.getByRole('button', { name: String(target.day), exact: true }).click();
    await page.locator('#dateHour').fill(String(Number(target.hour)));
    await page.locator('#dateMinute').fill(String(Number(target.minute)));
    const expectedDate = `${target.year}-${String(target.month).padStart(2,'0')}-${String(target.day).padStart(2,'0')}`;
    const reservationMode = await page.getByRole('button', { name: '예약', exact: true }).getAttribute('class');
    if ((await date.innerText()).trim() !== expectedDate || Number(await page.locator('#dateHour').inputValue()) !== Number(target.hour) || Number(await page.locator('#dateMinute').inputValue()) !== Number(target.minute) || !(await page.locator('#open20').isChecked()) || !reservationMode?.split(/\s+/).includes('on')) throw new Error('Tistory reservation readback differs');
    return { channel, publishAt: new Date(at).toISOString(), localDate: expectedDate, hour: target.hour, minute: target.minute };
  }
  throw new Error('Platform reservation adapter unavailable');
}
function dateTooSoon(at) { return Date.parse(at) <= Date.now() + 10 * 60_000; }

export function reservationReceiptMatches(text, title, at) {
  if (!text.includes(title) || !/예약/.test(text)) return false;
  const target = seoulScheduleParts(at);
  const date = new RegExp(`${target.year}\\s*[.\\-/년]\\s*0?${target.month}\\s*[.\\-/월]\\s*0?${target.day}(?:\\s*일)?`);
  const time = new RegExp(`(?:^|\\D)0?${Number(target.hour)}\\s*[:시]\\s*${target.minute}(?:\\D|$)`);
  return date.test(text) && time.test(text);
}

// Count entries in the Naver "예약 발행 글" list whose title line is the approved title and whose next line is the exact Seoul time.
// Matching per entry keeps one post's title from pairing with another post's time.
export function naverReservationListCount(text, title, at) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
  if (!lines.some(line => line.includes('예약 발행'))) return 0;
  return lines.filter((line, index) => line === title.trim() && lines[index + 1] && reservationReceiptMatches(`예약 ${line} ${lines[index + 1]}`, title, at)).length;
}
export function naverReservationListDiagnostics(text, title, at) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n').map(line => line.trim()).filter(Boolean);
  return `list lines ${lines.length}, heading ${lines.some(line => line.includes('예약 발행'))}, exact title lines ${lines.filter(line => line === title.trim()).length}, matching time lines ${lines.filter(line => reservationReceiptMatches(`예약 ${title} ${line}`, title, at)).length}`;
}

// Find the submit control in the reservation panel, even if the editor adds
// another "발행" button elsewhere or changes DOM order while the panel is open.
export function naverFinalReservationButton(frame) {
  return frame.locator('#radio_time2')
    .locator('xpath=ancestor::*[.//button[normalize-space()="발행"]][1]')
    .getByRole('button', { name: '발행', exact: true });
}

// Open a separate editor tab only to read the reservation list, then close it. Never edits or publishes.
export async function readNaverReservationList(context, handle) {
  const page = markAutomationPage(await context.newPage());
  try {
    await page.goto(`https://blog.naver.com/${handle}?Redirect=Write&`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    const frame = page.frameLocator('iframe#mainFrame');
    await frame.locator('.se-title-text .se-text-paragraph').waitFor({ state: 'visible', timeout: 30_000 });
    const resumePrompt = frame.locator('.se-popup-alert-confirm').filter({ hasText: '작성 중인 글이 있습니다' });
    if (await resumePrompt.isVisible().catch(() => false)) {
      await resumePrompt.locator('.se-popup-button-cancel').click();
      await resumePrompt.waitFor({ state: 'hidden', timeout: 5000 });
    }
    const listButton = frame.getByRole('button', { name: /^예약 발행/ });
    if (await listButton.count() === 0) return '';
    await listButton.first().click();
    const popup = frame.locator('[class*="layer_popup"]').filter({ hasText: '예약 발행 글' }).first();
    await popup.waitFor({ state: 'visible', timeout: 10_000 });
    return await popup.innerText();
  } finally {
    await page.close().catch(() => {});
  }
}

// Tistory post list (checked on the real list, 2026-11-25): each .post_cont has a.link_cont[title] with
// span.info_status "[예약]" and span.txt_info "YYYY-MM-DD HH:MM" in Seoul time. Entries are matched one by one,
// so one post's title cannot pair with another post's time.
export function tistoryReservationEntries(entries, title, at) {
  const target = seoulScheduleParts(at);
  const expected = `${target.year}-${String(target.month).padStart(2, '0')}-${String(target.day).padStart(2, '0')} ${target.hour}:${target.minute}`;
  return entries.filter(entry => entry.title === title.trim() && entry.status.includes('예약') && entry.times.includes(expected));
}
export function tistoryRecheckResult(entries, job) {
  const matches = tistoryReservationEntries(entries, job.draft.title, job.schedule.at);
  if (matches.length !== 1) return { verified: false, count: matches.length, reason: matches.length === 0 ? 'Approved title and Seoul time are not in the Tistory post list' : `Tistory post list has ${matches.length} matching reservations; inspect duplicates on the platform` };
  let reservationUrl;
  try {
    const parsed = new URL(matches[0].url);
    if (parsed.protocol === 'https:' && parsed.hostname === `${job.accountHandle}.tistory.com`) reservationUrl = parsed.href;
  } catch {}
  if (!reservationUrl) return { verified: false, count: 1, reason: 'Matching Tistory reservation has no trusted post URL; inspect the platform' };
  return { verified: true, count: 1, accountHandle: job.accountHandle, publishAt: job.schedule.at, evidence: 'Re-check: Tistory post list shows exactly one [예약] entry with the approved title and Seoul publication time', remoteId: new URL(reservationUrl).pathname.match(/^\/(\d+)$/)?.[1] || null, reservationUrl };
}

// Open a separate tab only to read the post list (first page, newest first), then close it. Never edits or publishes.
export async function readTistoryPostList(context, handle) {
  const page = markAutomationPage(await context.newPage());
  try {
    await page.goto(`https://${handle}.tistory.com/manage/posts/`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
    // The list renders after load; a blog with no posts never shows an entry, which reads as an empty list.
    await page.locator('.post_cont').first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
    return await page.locator('.post_cont').evaluateAll(items => items.map(item => {
      const link = item.querySelector('a.link_cont');
      return { title: (link?.getAttribute('title') || '').trim(), status: (item.querySelector('.info_status')?.textContent || '').trim(), times: [...item.querySelectorAll('.txt_info')].map(element => element.textContent.trim()), url: link?.href || null };
    }));
  } finally {
    await page.close().catch(() => {});
  }
}

// Re-check an uncertain submission by reading the channel's reservation list. Never edits or publishes.
// Exactly one entry with the approved title and Seoul time confirms it; none or duplicates stay unknown.
export async function recheckPlatformReservation(job) {
  if (!['naver', 'tistory'].includes(job.channel)) throw new Error('Reservation list re-check is unavailable for this channel');
  const cdpEndpoint = process.env.POSTGEN_BROWSER_CDP_ENDPOINT || process.env.POSTGEN_EDGE_CDP_ENDPOINT;
  const context = cdpEndpoint
    ? (await sharedExistingEdge(cdpEndpoint)).context
    : await chromium.launchPersistentContext(path.join(profileRoot(), job.accountId), { channel: 'msedge', headless: false, acceptDownloads: false });
  try {
    if (job.channel === 'tistory') {
      return tistoryRecheckResult(await readTistoryPostList(context, job.accountHandle), job);
    }
    const listUrl = `https://blog.naver.com/${job.accountHandle}?Redirect=Write&`;
    const listText = await readNaverReservationList(context, job.accountHandle);
    const count = naverReservationListCount(listText, job.draft.title, job.schedule.at);
    if (count !== 1) return { verified: false, count, reason: count === 0 ? `Approved title and Seoul time are not in the Naver reservation list (${naverReservationListDiagnostics(listText, job.draft.title, job.schedule.at)})` : `Naver reservation list has ${count} entries with the approved title and time; remove duplicates on the platform` };
    return { verified: true, count, accountHandle: job.accountHandle, publishAt: job.schedule.at, evidence: 'Re-check: Naver editor reservation list shows exactly one entry with the approved title and exact Seoul publication time', remoteId: null, reservationUrl: listUrl };
  } finally {
    if (!cdpEndpoint) await context.close();
  }
}

export async function submitPlatformReservation(sessionId, job, beforeSubmit = async () => {}) {
  const session = sessions.get(sessionId);
  if (!session || session.jobId !== job.id || session.channel !== job.channel || session.accountHandle !== job.accountHandle) throw new Error('Editor session does not match approved account');
  await stage('편집기 재확인', session.page, async () => {
    if (job.channel === 'naver') assertNaverBodyHasNoHashtags(job.draft.body, job.draft.tags || []);
    const editor = await readEditorSession(sessionId);
    if (editor.title.trim() !== job.draft.title.trim() || editor.body.trim() !== job.draft.body.trim()) throw new Error('Editor content differs from approved draft');
    if (!session.mapping && job.draft.images.length) {
      const currentSources = await nativeImageSources(session.page, job.channel);
      if (currentSources.length !== job.draft.images.length || JSON.stringify(currentSources) !== JSON.stringify(session.imageSources)) throw new Error('Approved images changed or disappeared from editor');
    }
  });
  await stage('예약 시각·태그 설정', session.page, async () => {
    const configured = await configurePlatformReservation(session.page, job.channel, job.schedule.at, job.draft.tags || []);
    if (configured.publishAt !== job.schedule.at) throw new Error('Reservation time mismatch');
  });
  const before = job.channel === 'naver' ? session.page.frames().find(frame => frame.name() === 'mainFrame')?.url() : session.page.url();
  let listedBefore = 0, tistoryBefore = [];
  if (job.channel === 'naver') {
    const finalButton = naverFinalReservationButton(session.page.frameLocator('iframe#mainFrame'));
    await stage('발행 버튼 확인', session.page, async () => {
      if (await finalButton.count() !== 1 || !(await finalButton.isVisible()) || !(await finalButton.isEnabled())) throw new Error('Naver final reservation button is unavailable or ambiguous');
      // Read the list before submitting so an existing reservation with the same title and time cannot count as this one.
      listedBefore = naverReservationListCount(await readNaverReservationList(session.context, job.accountHandle), job.draft.title, job.schedule.at);
    });
    // Reading the list opens and closes another tab; stage() brings the editor back before the tag check and final click.
    await stage('태그 최종 확인', session.page, async () => {
      const frame = session.page.frameLocator('iframe#mainFrame');
      await recordNaverTagSnapshot(frame, 'before-final-click');
      return reconcileNaverTags(frame, session.page, job.draft.tags || [], 500);
    });
    await stage('최종 예약 등록', session.page, async () => {
      if (await finalButton.count() !== 1 || !(await finalButton.isVisible()) || !(await finalButton.isEnabled())) throw new Error('Naver final reservation button changed before submission');
      await beforeSubmit();
      await finalButton.click({ timeout: 10_000 });
    });
  } else {
    await stage('발행 버튼 확인', session.page, async () => {
      if (await session.page.locator('#publish-btn').count() !== 1) throw new Error('Tistory final reservation button is ambiguous');
      // Read the list before submitting so an existing reservation with the same title and time cannot count as this one.
      tistoryBefore = tistoryReservationEntries(await readTistoryPostList(session.context, job.accountHandle), job.draft.title, job.schedule.at);
    });
    await stage('태그 최종 확인', session.page, () => verifyTistoryTags(session.page, job.draft.tags || []));
    await beforeSubmit();
    await session.page.locator('#publish-btn').click();
  }
  const currentUrl = () => job.channel === 'naver' ? session.page.frames().find(frame => frame.name() === 'mainFrame')?.url() || session.page.url() : session.page.url();
  let candidate = currentUrl();
  for (let attempt = 0; attempt < 30 && candidate === before; attempt++) { await new Promise(resolve => setTimeout(resolve, 500)); candidate = currentUrl(); }
  if (job.channel === 'naver') {
    // After submitting, Naver shows the post list, which has no reservation time. The editor's reservation list does.
    let listedAfter = 0, listText = '';
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        listText = await readNaverReservationList(session.context, job.accountHandle);
        listedAfter = naverReservationListCount(listText, job.draft.title, job.schedule.at);
        if (listedAfter !== listedBefore || attempt === 2) break;
        await session.page.waitForTimeout(2000);
      }
    }
    catch (error) { return { verified: false, reason: `Naver reservation list could not be read (${error.message}); inspect platform before retrying`, candidateUrl: candidate }; }
    if (listedAfter !== listedBefore + 1) return { verified: false, reason: `Naver reservation list does not show one new entry with the approved title and exact Seoul time (before ${listedBefore}, after ${listedAfter}; ${naverReservationListDiagnostics(listText, job.draft.title, job.schedule.at)}); inspect platform before retrying`, candidateUrl: candidate };
    const logNo = (() => { try { return new URL(candidate).searchParams.get('logNo'); } catch { return null; } })();
    return { verified: true, accountHandle: job.accountHandle, publishAt: job.schedule.at, evidence: 'Naver editor reservation list gained one entry with the approved title and exact Seoul publication time', remoteId: logNo, reservationUrl: channels.naver(new URL(candidate).hostname) ? candidate : null };
  }
  if (job.channel === 'tistory') {
    // After submitting, Tistory goes to the post list, which renders late; read it again in its own tab.
    let after = [];
    try { after = tistoryReservationEntries(await readTistoryPostList(session.context, job.accountHandle), job.draft.title, job.schedule.at); }
    catch (error) { return { verified: false, reason: `Tistory post list could not be read (${error.message}); inspect platform before retrying`, candidateUrl: candidate }; }
    const added = after.filter(entry => !tistoryBefore.some(previous => previous.url === entry.url));
    if (after.length !== tistoryBefore.length + 1 || added.length !== 1) return { verified: false, reason: `Tistory post list does not show one new [예약] entry with the approved title and exact Seoul time (before ${tistoryBefore.length}, after ${after.length}); inspect platform before retrying`, candidateUrl: candidate };
    const remoteId = (() => { try { return new URL(added[0].url).pathname.match(/^\/(\d+)$/)?.[1] || null; } catch { return null; } })();
    return { verified: true, accountHandle: job.accountHandle, publishAt: job.schedule.at, evidence: 'Tistory post list gained one [예약] entry with the approved title and exact Seoul publication time', remoteId, reservationUrl: added[0].url && channels.tistory(new URL(added[0].url).hostname) ? added[0].url : null };
  }
  const visible = job.channel === 'naver' ? await session.page.frameLocator('iframe#mainFrame').locator('body').innerText().catch(() => '') : await session.page.locator('body').innerText().catch(() => '');
  const allowed = channels[job.channel];
  if (candidate === before || !allowed(new URL(candidate).hostname) || !reservationReceiptMatches(visible, job.draft.title, job.schedule.at)) return { verified: false, reason: 'Reservation receipt does not show the approved title and exact Seoul publication time; inspect platform before retrying', candidateUrl: candidate };
  return { verified: true, accountHandle: job.accountHandle, publishAt: job.schedule.at, evidence: 'Platform reservation page displays approved title and exact Seoul publication time', reservationUrl: candidate };
}
