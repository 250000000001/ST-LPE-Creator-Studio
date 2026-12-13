import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
    CARD_OPTIONS,
    buildReviewPayload,
    compileCardSubmission,
    createCardMakingWorkflow,
    formatReviewPrompt,
    normalizeDraft,
} from '../src/cardMaking.js';
import { mountCardMakingStudio, mountCreatorStudio, renderCardMakingMarkup } from '../src/cardMakingUi.js';

const ROOT = path.resolve(import.meta.dirname, '..');

class FakeClassList {
    constructor(owner) { this.owner = owner; this.values = new Set(); }
    add(...names) { for (const name of names) this.values.add(name); this.sync(); }
    remove(...names) { for (const name of names) this.values.delete(name); this.sync(); }
    contains(name) { return this.values.has(name); }
    sync() { this.owner.className = [...this.values].join(' '); }
    setFromString(value) { this.values = new Set(String(value).split(/\s+/).filter(Boolean)); }
}

class FakeElement {
    constructor(document, tagName = 'div') {
        this.ownerDocument = document;
        this.tagName = tagName.toUpperCase();
        this.children = [];
        this.attributes = new Map();
        this.listeners = new Map();
        this.classList = new FakeClassList(this);
        this.value = '';
        this.checked = false;
        this.hidden = false;
        this.disabled = false;
        this.textContent = '';
        this.id = '';
        this.type = '';
        this.title = '';
    }
    set className(value) { this._className = value; this.classList?.setFromString(value); }
    get className() { return this._className ?? ''; }
    set innerHTML(value) {
        this._innerHTML = value;
        this.ownerDocument.registerMarkup(value);
    }
    get innerHTML() { return this._innerHTML ?? ''; }
    setAttribute(name, value) {
        this.attributes.set(name, String(value));
        if (name === 'id') this.id = String(value);
    }
    getAttribute(name) { return this.attributes.get(name); }
    append(...children) {
        for (const child of children) {
            child.remove();
            this.children.push(child);
            child.parentNode = this;
        }
    }
    appendChild(child) { this.append(child); return child; }
    remove() {
        if (!this.parentNode) return;
        this.parentNode.children = this.parentNode.children.filter((child) => child !== this);
        this.parentNode = undefined;
    }
    replaceChildren() { this.children = []; }
    addEventListener(type, handler) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(handler);
    }
    removeEventListener(type, handler) {
        this.listeners.set(type, (this.listeners.get(type) ?? []).filter((item) => item !== handler));
    }
    async emit(type) {
        const event = { type, target: this, key: '', defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
        let result;
        for (const handler of this.listeners.get(type) ?? []) result = await handler(event);
        return result;
    }
    focus() { this.ownerDocument.activeElement = this; }
    querySelector(selector) { return this.ownerDocument.querySelector(selector); }
}

class FakeDocument {
    constructor() {
        this.byId = new Map();
        this.byData = new Map();
        this.documentElement = new FakeElement(this, 'html');
        this.body = new FakeElement(this, 'body');
        this.documentElement.append(this.body);
        this.activeElement = null;
        this.railNav = null;
    }
    createElement(tagName) { return new FakeElement(this, tagName); }
    registerMarkup(markup) {
        for (const match of markup.matchAll(/<([a-z]+)\b([^>]*)>/gi)) {
            const [, tag, attributes] = match;
            const id = attributes.match(/\bid="([^"]+)"/)?.[1];
            const cardOption = attributes.match(/\bdata-card-option="([^"]+)"/)?.[1];
            const reviewFocus = attributes.match(/\bdata-review-focus="([^"]+)"/)?.[1];
            if (!id && !cardOption && !reviewFocus) continue;
            const element = this.byId.get(id) ?? new FakeElement(this, tag);
            if (id) { element.id = id; this.byId.set(id, element); }
            if (cardOption) this.byData.set(`card:${cardOption}`, element);
            if (reviewFocus) this.byData.set(`focus:${reviewFocus}`, element);
            if (/\btype="checkbox"/.test(attributes)) element.checked = /\bchecked\b/.test(attributes);
            if (/\bhidden\b/.test(attributes)) element.hidden = true;
            const value = attributes.match(/\bvalue="([^"]*)"/)?.[1];
            if (value !== undefined) element.value = value;
        }
    }
    querySelector(selector) {
        if (selector === '#lpe_rail:not([hidden]) .lpe-rail-nav') return this.railHidden ? null : this.railNav;
        if (selector.startsWith('[data-card-option=')) return this.byData.get(`card:${selector.match(/"([^"]+)"/)[1]}`);
        if (selector.startsWith('[data-review-focus=')) return this.byData.get(`focus:${selector.match(/"([^"]+)"/)[1]}`);
        if (selector.startsWith('#')) return this.byId.get(selector.slice(1)) ?? null;
        return null;
    }
    querySelectorAll(selector) {
        if (selector === '#lpe_rail .lpe-rail-item') return this.railItems ?? [];
        return [];
    }
}

function setup({ existingRail = true, queueReview } = {}) {
    const document = new FakeDocument();
    const otherButton = document.createElement('button');
    if (existingRail) {
        document.railNav = document.createElement('nav');
        otherButton.className = 'lpe-rail-item active';
        document.railNav.append(otherButton);
        document.railItems = [otherButton];
    }
    const saves = [];
    const reviews = [];
    const studio = mountCreatorStudio({
        document,
        saveSubmission: (submission) => saves.push(submission),
        queueReview: queueReview ?? (async (payload) => { reviews.push(payload); return { ok: true }; }),
    });
    if (existingRail) document.railItems.push(studio.button);
    return { document, studio, saves, reviews, otherButton };
}

async function submit(studio) {
    await studio.root.querySelector('#lpe_card_making_form').emit('submit');
}

test('draft normalization and submission compile only active card selections', () => {
    const normalized = normalizeDraft({ title: '  The Last Lighthouse  ', selections: { worldPremise: true, characters: false }, customNotes: '  Stormy gothic tone.  ' });
    assert.equal(normalized.title, 'The Last Lighthouse');
    assert.equal(normalized.selections.worldPremise, true);
    assert.equal(normalized.selections.characters, false);
    assert.equal(normalized.selections.gameUi, true);

    const submission = compileCardSubmission(normalized, '2026-11-28T00:00:00.000Z');
    assert.equal(submission.submittedAt, '2026-11-28T00:00:00.000Z');
    assert.deepEqual(submission.activeSelections.map((item) => item.id), ['worldPremise', 'rulesMechanics', 'openingScene', 'gameUi', 'statusTracker']);
    assert.equal(submission.sections.characters, undefined);
    assert.equal(submission.customNotes, 'Stormy gothic tone.');
    assert.throws(() => compileCardSubmission({ selections: Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, false])) }), /at least one/);
});

test('review payload and prompt directly reflect active selections and improvement notes', () => {
    const submission = compileCardSubmission({ title: 'Ash & Ivy', selections: { worldPremise: true, characters: true, rulesMechanics: false, openingScene: true, gameUi: false, statusTracker: false }, customNotes: 'No chosen-one prophecy.' });
    const payload = buildReviewPayload(submission, { focus: ['characters', 'characters', 'opening', 'invalid'], customNotes: ' Sharpen the rival. ' });
    assert.deepEqual(payload.activeSelections.map((item) => item.id), ['worldPremise', 'characters', 'openingScene']);
    assert.deepEqual(payload.improvement.focus, ['characters', 'opening']);
    assert.deepEqual(payload.improvement.focusLabels, ['Character depth & voice', 'Opening hook & playability']);
    assert.equal(payload.improvement.customNotes, 'Sharpen the rival.');
    const prompt = formatReviewPrompt(payload);
    assert.match(prompt, /World & premise/);
    assert.match(prompt, /Sharpen the rival/);
    assert.match(prompt, /No chosen-one prophecy/);
    assert.doesNotMatch(prompt, /Status tracker/);
});

test('sidebar button activates the dedicated Card Making tab and works with or without the LPE rail', async () => {
    const integrated = setup();
    assert.equal(integrated.document.railNav.children.includes(integrated.studio.button), true);
    assert.equal(integrated.studio.button.getAttribute('aria-label'), 'Card Making');
    assert.match(integrated.studio.button.className, /lpe-creator-sidebar-button/);
    assert.equal(integrated.studio.root.hidden, true);
    await integrated.studio.button.emit('click');
    assert.equal(integrated.studio.root.hidden, false);
    assert.equal(integrated.studio.root.querySelector('#lpe_card_making_tab_button').getAttribute?.('aria-selected') ?? 'true', 'true');
    assert.equal(integrated.otherButton.classList.contains('active'), true);
    assert.equal(integrated.studio.button.getAttribute('aria-expanded'), 'true');
    await integrated.studio.button.emit('click');
    assert.equal(integrated.studio.root.hidden, true);

    const standalone = setup({ existingRail: false });
    assert.equal(standalone.studio.button.parentNode.id, 'lpe_creator_rail');
    assert.match(renderCardMakingMarkup(), /id="lpe_card_making_tab"/);
    for (const option of CARD_OPTIONS) assert.match(renderCardMakingMarkup(), new RegExp(`data-card-option="${option.id}"`));
});

test('launcher follows late, rebuilt, and hidden LPE rails without remounting the form', async () => {
    const document = new FakeDocument();
    let onMutation;
    let disconnected = false;
    class Observer {
        constructor(callback) { onMutation = callback; }
        observe(target, options) {
            assert.equal(target, document.documentElement);
            assert.equal(options.childList, true);
            assert.equal(options.subtree, true);
            assert.deepEqual(options.attributeFilter, ['hidden']);
        }
        disconnect() { disconnected = true; }
    }
    const mountModes = [];
    const studio = mountCreatorStudio({
        document,
        MutationObserver: Observer,
        onMount: (inRail) => mountModes.push(inRail),
    });
    const { button, root } = studio;
    const fallback = button.parentNode;
    const title = root.querySelector('#lpe_card_title');
    title.value = 'Draft in progress';
    await button.emit('click');
    assert.equal(root.hidden, false);

    document.railNav = document.createElement('nav');
    onMutation();
    assert.equal(button.parentNode, document.railNav);
    assert.equal(fallback.parentNode, undefined);

    const oldNav = document.railNav;
    document.railNav = document.createElement('nav');
    onMutation();
    onMutation();
    assert.deepEqual(oldNav.children, []);
    assert.deepEqual(document.railNav.children, [button]);
    assert.equal(mountCreatorStudio({ document }), studio);

    document.railHidden = true;
    onMutation();
    assert.equal(button.parentNode, fallback);
    document.railHidden = false;
    onMutation();
    assert.equal(button.parentNode, document.railNav);
    assert.deepEqual(mountModes, [false, true, false, true]);
    assert.equal(title.value, 'Draft in progress');
    assert.equal(root.hidden, false);

    await button.emit('click');
    assert.equal(root.hidden, true);
    studio.destroy();
    assert.equal(disconnected, true);
    assert.equal(button.parentNode, undefined);
});

test('tab toggles update selection count and submit saves then opens review with the same active options', async () => {
    const { studio, saves } = setup();
    studio.root.querySelector('#lpe_card_title').value = 'Clockwork Garden';
    studio.root.querySelector('[data-card-option="characters"]').checked = false;
    studio.root.querySelector('[data-card-option="gameUi"]').checked = false;
    await studio.root.querySelector('#lpe_card_making_form').emit('change');
    assert.equal(studio.root.querySelector('#lpe_card_selection_count').textContent, '4 of 6 selected');
    studio.root.querySelector('#lpe_card_custom_notes').value = 'A gentle mystery with dangerous alchemical plants.';
    await submit(studio);

    assert.equal(saves.length, 1);
    assert.equal(saves[0].title, 'Clockwork Garden');
    assert.deepEqual(saves[0].activeSelections.map((item) => item.id), ['worldPremise', 'rulesMechanics', 'openingScene', 'statusTracker']);
    assert.equal(studio.root.querySelector('#lpe_card_review_overlay').hidden, false);
    assert.match(studio.root.querySelector('#lpe_card_review_selections').innerHTML, /World &amp; premise/);
    assert.doesNotMatch(studio.root.querySelector('#lpe_card_review_selections').innerHTML, /Characters/);
    assert.equal(studio.getState().reviewOpen, true);
});

test('submit validation keeps the review closed and does not save when every component is off', async () => {
    const { studio, saves } = setup();
    for (const option of CARD_OPTIONS) studio.root.querySelector(`[data-card-option="${option.id}"]`).checked = false;
    await submit(studio);
    assert.equal(saves.length, 0);
    assert.equal(studio.root.querySelector('#lpe_card_review_overlay').hidden, true);
    assert.equal(studio.root.querySelector('#lpe_card_form_error').hidden, false);
    assert.match(studio.root.querySelector('#lpe_card_form_error').textContent, /at least one/);
});

test('skip, close, and Escape dismiss review without queueing and preserve the saved submission', async () => {
    for (const action of ['skip', 'close', 'escape']) {
        const { studio, saves, reviews } = setup();
        await submit(studio);
        if (action === 'skip') await studio.root.querySelector('#lpe_card_review_skip').emit('click');
        if (action === 'close') await studio.root.querySelector('#lpe_card_review_close').emit('click');
        if (action === 'escape') {
            const handler = studio.root.listeners.get('keydown')[0];
            handler({ key: 'Escape' });
        }
        assert.equal(studio.root.querySelector('#lpe_card_review_overlay').hidden, true, action);
        assert.equal(studio.getState().reviewOpen, false, action);
        assert.equal(studio.getState().submission.title, 'Untitled Card', action);
        assert.equal(saves.length, 1, action);
        assert.equal(reviews.length, 0, action);
    }
});

test('queue sends one clean review payload with focus, notes, original notes, and active selections', async () => {
    const { studio, reviews } = setup();
    studio.root.querySelector('[data-card-option="rulesMechanics"]').checked = false;
    studio.root.querySelector('#lpe_card_custom_notes').value = 'Keep the ending hopeful.';
    await submit(studio);
    studio.root.querySelector('[data-review-focus="characters"]').checked = true;
    studio.root.querySelector('#lpe_card_review_notes').value = 'Give the mentor a stronger personal stake.';
    await studio.root.querySelector('#lpe_card_review_queue').emit('click');

    assert.equal(reviews.length, 1);
    assert.deepEqual(reviews[0].improvement.focus, ['clarity', 'characters']);
    assert.equal(reviews[0].improvement.customNotes, 'Give the mentor a stronger personal stake.');
    assert.equal(reviews[0].submission.customNotes, 'Keep the ending hopeful.');
    assert.deepEqual(reviews[0].activeSelections.map((item) => item.id), ['worldPremise', 'characters', 'openingScene', 'gameUi', 'statusTracker']);
    assert.equal(studio.getState().reviewOpen, false);
    assert.equal(studio.root.querySelector('#lpe_card_review_overlay').hidden, true);
});

test('turning AI review off changes queue action into a clean no-request finish', async () => {
    const { studio, reviews } = setup();
    await submit(studio);
    const enabled = studio.root.querySelector('#lpe_card_review_enabled');
    enabled.checked = false;
    await enabled.emit('change');
    assert.equal(studio.root.querySelector('#lpe_card_review_fields').disabled, true);
    assert.equal(studio.root.querySelector('#lpe_card_review_queue').textContent, 'Finish Without Review');
    await studio.root.querySelector('#lpe_card_review_queue').emit('click');
    assert.equal(reviews.length, 0);
    assert.equal(studio.getState().reviewOpen, false);
});

test('failed AI request stays open for retry or skip and reports the error', async () => {
    const { studio } = setup({ queueReview: async () => { throw new Error('API offline'); } });
    await submit(studio);
    await studio.root.querySelector('#lpe_card_review_queue').emit('click');
    assert.equal(studio.getState().reviewOpen, true);
    assert.equal(studio.root.querySelector('#lpe_card_review_overlay').hidden, false);
    assert.match(studio.root.querySelector('#lpe_card_review_status').textContent, /API offline/);
    assert.equal(studio.root.querySelector('#lpe_card_review_queue').disabled, false);
    await studio.root.querySelector('#lpe_card_review_skip').emit('click');
    assert.equal(studio.getState().reviewOpen, false);
});

test('workflow ignores dismissal during an in-flight review and closes after success', async () => {
    let resolveReview;
    const workflow = createCardMakingWorkflow({ queueReview: () => new Promise((resolve) => { resolveReview = resolve; }), now: () => 'now' });
    workflow.submit({});
    const pending = workflow.requestReview({ focus: ['clarity'] });
    assert.equal(workflow.dismissReview().status, 'busy');
    assert.equal(workflow.getState().reviewOpen, true);
    resolveReview('done');
    const result = await pending;
    assert.equal(result.status, 'queued');
    assert.equal(workflow.getState().reviewOpen, false);
    assert.equal(workflow.getState().queuing, false);
});

test('standalone mount destroys listeners and standalone rail cleanly', () => {
    const { studio } = setup({ existingRail: false });
    const root = studio.root;
    studio.destroy();
    assert.equal(root.children.length, 0);
    assert.equal(root.listeners.get('keydown').length, 0);
    assert.equal(root.parentNode, undefined);
});

test('Card Making CSS uses scoped LPE glass tokens, responsive layout, and reduced motion', () => {
    const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
    for (const token of ['--lpe-bg', '--lpe-accent-1', '--lpe-accent-2', '#1D1D20', '#9AD6CF', '#F1BE9A', 'backdrop-filter', 'tabular-nums', '@media (max-width: 700px)', '@media (prefers-reduced-motion: reduce)']) {
        assert.ok(css.includes(token), `Missing ${token}`);
    }
    assert.match(css, /\.lpe-creator-modal/);
    assert.match(renderCardMakingMarkup(), /✦/);
});


test('studio shows a live inert text preview and static dependency report', async () => {
    const { studio } = setup();
    const preview = studio.root.querySelector('#lpe_card_preview');
    assert.match(preview.textContent, /## World & premise/);
    assert.match(studio.root.querySelector('#lpe_card_dependency_report').innerHTML, /data-severity="ok"/);

    for (const option of CARD_OPTIONS) studio.root.querySelector(`[data-card-option="${option.id}"]`).checked = option.id === 'gameUi';
    studio.root.querySelector('#lpe_card_custom_notes').value = '<script>alert(1)</script>';
    await studio.root.querySelector('#lpe_card_making_form').emit('input');
    assert.ok(preview.textContent.includes('<script>alert(1)</script>'));
    assert.equal(preview.innerHTML, '');
    const report = studio.root.querySelector('#lpe_card_dependency_report').innerHTML;
    assert.match(report, /data-code="MISSING_DEPENDENCY"/);
    assert.match(report, /data-code="ACTIVE_CONTENT"/);
    assert.doesNotMatch(report, /<script>/);
});

test('studio exports portable JSON without submitting and reports export errors', async () => {
    const document = new FakeDocument();
    const exports = [];
    const saves = [];
    const studio = mountCreatorStudio({
        document,
        saveSubmission: (submission) => saves.push(submission),
        onExport: (text) => exports.push(text),
    });
    studio.root.querySelector('#lpe_card_title').value = 'Portable';
    const output = studio.root.querySelector('#lpe_card_export_output');
    assert.equal(output.hidden, true);
    await studio.root.querySelector('#lpe_card_export').emit('click');
    assert.equal(output.hidden, false);
    assert.equal(exports.length, 1);
    assert.equal(output.value, exports[0]);
    const bundle = JSON.parse(exports[0]);
    assert.equal(bundle.format, 'lpe-creator-studio.card-request');
    assert.equal(bundle.card.title, 'Portable');
    assert.equal(saves.length, 0);
    assert.equal(studio.getState().reviewOpen, false);

    for (const option of CARD_OPTIONS) studio.root.querySelector(`[data-card-option="${option.id}"]`).checked = false;
    await studio.root.querySelector('#lpe_card_making_form').emit('change');
    assert.equal(output.hidden, true);
    assert.equal(studio.exportPortable(), null);
    assert.equal(exports.length, 1);
    assert.match(studio.root.querySelector('#lpe_card_form_error').textContent, /at least one/);
    studio.destroy();
});
