import {
    CARD_OPTIONS,
    REVIEW_FOCUS_OPTIONS,
    createCardMakingWorkflow,
    getActiveSelections,
    normalizeDraft,
} from './cardMaking.js';
import { buildInertPreviewText, checkStaticDependencies, exportPortableJson } from './authoringTools.js';
import { exportPackage, exportProject, exportV2Json, exportV3Png, safeFileName } from './cardCompiler.js';

function escapeHtml(value) {
    return String(value ?? '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#039;');
}

function checked(value) {
    return value ? ' checked' : '';
}

export function renderCardMakingMarkup(initialDraft = {}) {
    const draft = normalizeDraft(initialDraft);
    const options = CARD_OPTIONS.map((option) => `
        <label class="lpe-creator-option" for="lpe_card_option_${option.id}">
            <input id="lpe_card_option_${option.id}" type="checkbox" data-card-option="${option.id}"${checked(draft.selections[option.id])}>
            <span class="lpe-creator-option-copy"><strong>${escapeHtml(option.label)}</strong><small>${escapeHtml(option.description)}</small></span>
        </label>`).join('');
    const focusOptions = REVIEW_FOCUS_OPTIONS.map((option, index) => `
        <label class="lpe-creator-focus" for="lpe_review_focus_${option.id}">
            <input id="lpe_review_focus_${option.id}" type="checkbox" data-review-focus="${option.id}"${checked(index === 0)}>
            <span>${escapeHtml(option.label)}</span>
        </label>`).join('');

    return `
        <header class="lpe-creator-header">
            <div><span class="lpe-ornament" aria-hidden="true">✦</span><span class="lpe-creator-kicker">CREATOR STUDIO</span><h2>Card Making</h2></div>
            <button id="lpe_creator_close" class="lpe-creator-icon-button" type="button" aria-label="Close Card Making">×</button>
        </header>
        <div class="lpe-creator-tabs" role="tablist" aria-label="Creator Studio">
            <button id="lpe_card_making_tab_button" class="lpe-creator-tab active" type="button" role="tab" aria-selected="true" aria-controls="lpe_card_making_tab">✦ Card Making</button>
        </div>
        <main id="lpe_card_making_tab" class="lpe-creator-body" role="tabpanel" aria-labelledby="lpe_card_making_tab_button">
            <p class="lpe-creator-intro">Choose exactly what belongs in your card. Only active sections are compiled and sent for review.</p>
            <form id="lpe_card_making_form">
                <div class="lpe-creator-field">
                    <label for="lpe_card_title">Card title <span>(optional)</span></label>
                    <input id="lpe_card_title" class="lpe-creator-input" type="text" maxlength="120" value="${escapeHtml(draft.title)}" placeholder="Name your next story">
                </div>
                <fieldset class="lpe-creator-fieldset">
                    <legend>Card components</legend>
                    <div class="lpe-creator-options">${options}</div>
                </fieldset>
                <div class="lpe-creator-field">
                    <label for="lpe_card_custom_notes">Custom notes</label>
                    <textarea id="lpe_card_custom_notes" class="lpe-creator-input" rows="5" placeholder="Genre, setting details, character ideas, hard constraints, style…">${escapeHtml(draft.customNotes)}</textarea>
                </div>
                <section class="lpe-creator-tools" aria-labelledby="lpe_card_tools_title">
                    <h3 id="lpe_card_tools_title" class="lpe-creator-tools-title">Preview, checks &amp; export</h3>
                    <pre id="lpe_card_preview" class="lpe-creator-preview" tabindex="0" aria-label="Inert text preview"></pre>
                    <ul id="lpe_card_dependency_report" class="lpe-creator-checks" aria-label="Static dependency checks" aria-live="polite"></ul>
                    <div class="lpe-creator-tool-row">
                        <button id="lpe_card_export" class="lpe-creator-secondary" type="button">Export Portable JSON</button>
                        <button id="lpe_card_export_v2" class="lpe-creator-secondary" type="button" data-card-export="v2">Export ST V2 JSON</button>
                        <button id="lpe_card_export_png" class="lpe-creator-secondary" type="button" data-card-export="v3png">Export V3 PNG</button>
                        <button id="lpe_card_export_project" class="lpe-creator-secondary" type="button" data-card-export="project">Export Project</button>
                        <button id="lpe_card_export_package" class="lpe-creator-secondary" type="button" data-card-export="package">Export Package</button>
                    </div>
                    <div class="lpe-creator-field">
                        <label for="lpe_card_preview_png">Preview PNG <span>(optional; a built-in preview is used otherwise)</span></label>
                        <input id="lpe_card_preview_png" class="lpe-creator-input" type="file" accept="image/png">
                    </div>
                    <textarea id="lpe_card_export_output" class="lpe-creator-input lpe-creator-export" rows="6" readonly hidden aria-label="Portable JSON export"></textarea>
                </section>
                <p id="lpe_card_form_error" class="lpe-creator-error" role="alert" hidden></p>
                <div class="lpe-creator-submit-row">
                    <span id="lpe_card_selection_count" class="lpe-creator-count lpe-tabular">${getActiveSelections(draft).length} of ${CARD_OPTIONS.length} selected</span>
                    <button id="lpe_card_submit" class="lpe-creator-primary" type="submit"><span aria-hidden="true">✦</span> Submit Card Request</button>
                </div>
            </form>
        </main>
        <div id="lpe_card_review_overlay" class="lpe-creator-modal-overlay" hidden>
            <section id="lpe_card_review_modal" class="lpe-creator-modal" role="dialog" aria-modal="true" aria-labelledby="lpe_card_review_title" aria-describedby="lpe_card_review_description">
                <header class="lpe-creator-modal-header">
                    <div><span class="lpe-ornament" aria-hidden="true">✦</span><h3 id="lpe_card_review_title">AI Review &amp; Improvement</h3></div>
                    <button id="lpe_card_review_close" class="lpe-creator-icon-button" type="button" aria-label="Skip AI review">×</button>
                </header>
                <div class="lpe-creator-modal-body">
                    <p id="lpe_card_review_description">Your card request is saved. Would you like an AI review based on your active selections?</p>
                    <div class="lpe-creator-active-summary"><strong>Included in this request</strong><ul id="lpe_card_review_selections"></ul></div>
                    <label class="lpe-creator-review-choice" for="lpe_card_review_enabled">
                        <input id="lpe_card_review_enabled" type="checkbox" checked>
                        <span><strong>Yes, review this request with AI</strong><small>No AI request is sent unless you choose “Queue AI Review”.</small></span>
                    </label>
                    <fieldset id="lpe_card_review_fields" class="lpe-creator-fieldset">
                        <legend>What should improve?</legend>
                        <div class="lpe-creator-focus-grid">${focusOptions}</div>
                        <div class="lpe-creator-field">
                            <label for="lpe_card_review_notes">Improvement notes</label>
                            <textarea id="lpe_card_review_notes" class="lpe-creator-input" rows="4" placeholder="What should the AI change, expand, or preserve?"></textarea>
                        </div>
                    </fieldset>
                    <p id="lpe_card_review_status" class="lpe-creator-status" role="status" aria-live="polite"></p>
                </div>
                <footer class="lpe-creator-modal-footer">
                    <button id="lpe_card_review_skip" class="lpe-creator-secondary" type="button">Skip Review</button>
                    <button id="lpe_card_review_queue" class="lpe-creator-primary" type="button">Queue AI Review</button>
                </footer>
            </section>
        </div>`;
}

export function mountCardMakingStudio({
    root,
    document: documentRef = globalThis.document,
    initialDraft,
    saveSubmission,
    queueReview,
    onSubmit,
    onReviewQueued,
    onExport,
    onClose,
    now = () => new Date().toISOString(),
} = {}) {
    if (!root) throw new Error('A root element is required for Card Making.');
    root.innerHTML = renderCardMakingMarkup(initialDraft);
    const $ = (selector) => root.querySelector(selector);
    const form = $('#lpe_card_making_form');
    const overlay = $('#lpe_card_review_overlay');
    const reviewEnabled = $('#lpe_card_review_enabled');
    const reviewFields = $('#lpe_card_review_fields');
    const reviewStatus = $('#lpe_card_review_status');
    const queueButton = $('#lpe_card_review_queue');
    const skipButton = $('#lpe_card_review_skip');
    let lastFocus = null;

    const workflow = createCardMakingWorkflow({
        saveSubmission,
        queueReview: async (payload) => {
            const result = await queueReview?.(payload);
            await onReviewQueued?.(payload, result);
            return result;
        },
    });

    function readDraft() {
        const selections = {};
        for (const option of CARD_OPTIONS) selections[option.id] = $(`[data-card-option="${option.id}"]`).checked;
        return normalizeDraft({
            title: $('#lpe_card_title').value,
            selections,
            customNotes: $('#lpe_card_custom_notes').value,
        });
    }

    function syncPreview(draft = readDraft()) {
        // textContent only: the preview is never parsed as HTML, so nothing in it can execute.
        $('#lpe_card_preview').textContent = buildInertPreviewText(draft);
        const report = checkStaticDependencies(draft);
        $('#lpe_card_dependency_report').innerHTML = report.issues.length
            ? report.issues.map((issue) => `<li class="lpe-creator-check" data-severity="${escapeHtml(issue.severity)}" data-code="${escapeHtml(issue.code)}">${escapeHtml(issue.message)}</li>`).join('')
            : '<li class="lpe-creator-check" data-severity="ok">No dependency or portability issues found.</li>';
        return report;
    }

    function syncSelectionCount() {
        const draft = readDraft();
        const count = getActiveSelections(draft).length;
        $('#lpe_card_selection_count').textContent = `${count} of ${CARD_OPTIONS.length} selected`;
        $('#lpe_card_form_error').hidden = true;
        $('#lpe_card_export_output').hidden = true;
        syncPreview(draft);
    }

    function onExportClick() {
        const output = $('#lpe_card_export_output');
        try {
            const text = exportPortableJson(readDraft(), { exportedAt: now() });
            output.value = text;
            output.hidden = false;
            $('#lpe_card_form_error').hidden = true;
            onExport?.(text);
            return text;
        } catch (error) {
            output.hidden = true;
            const errorBox = $('#lpe_card_form_error');
            errorBox.textContent = error.message;
            errorBox.hidden = false;
            return null;
        }
    }

    function download(file) {
        const Blob_ = documentRef?.defaultView?.Blob ?? globalThis.Blob;
        const urlApi = documentRef?.defaultView?.URL ?? globalThis.URL;
        if (!documentRef?.createElement || !Blob_ || !urlApi?.createObjectURL) return;
        const url = urlApi.createObjectURL(new Blob_([file.bytes ?? file.text], { type: file.mime }));
        const link = documentRef.createElement('a');
        link.href = url;
        link.download = file.filename;
        link.click();
        urlApi.revokeObjectURL?.(url);
    }

    async function readPreviewPng() {
        const file = $('#lpe_card_preview_png')?.files?.[0];
        return file ? new Uint8Array(await file.arrayBuffer()) : undefined;
    }

    async function onCardExport(kind) {
        const errorBox = $('#lpe_card_form_error');
        try {
            const draft = readDraft();
            const stamp = now();
            const title = draft.title || 'card';
            let file;
            if (kind === 'v2') {
                const out = exportV2Json(draft, { now: stamp });
                file = { text: out.text, filename: out.filename, mime: 'application/json' };
            } else if (kind === 'v3png') {
                const out = exportV3Png(draft, { now: stamp, previewPng: await readPreviewPng() });
                file = { bytes: out.bytes, filename: out.filename, mime: 'image/png' };
            } else if (kind === 'project') {
                file = { text: exportProject(draft, { exportedAt: stamp }), filename: safeFileName(title, 'project.json'), mime: 'application/json' };
            } else {
                file = { text: exportPackage(draft, { exportedAt: stamp, previewPng: await readPreviewPng() }), filename: safeFileName(title, 'lpe-package.json'), mime: 'application/json' };
            }
            errorBox.hidden = true;
            download(file);
            onExport?.(file.text ?? file.bytes, { kind, filename: file.filename });
            return file;
        } catch (error) {
            errorBox.textContent = error.message;
            errorBox.hidden = false;
            return null;
        }
    }

    const exportButtons = [...(root.querySelectorAll?.('[data-card-export]') ?? [])].map((button) => {
        const handler = () => onCardExport(button.dataset.cardExport);
        button.addEventListener('click', handler);
        return [button, handler];
    });

    function syncReviewEnabled() {
        reviewFields.disabled = !reviewEnabled.checked;
        queueButton.textContent = reviewEnabled.checked ? 'Queue AI Review' : 'Finish Without Review';
    }

    function openReview(submission) {
        lastFocus = documentRef?.activeElement;
        $('#lpe_card_review_selections').innerHTML = submission.activeSelections
            .map((selection) => `<li>${escapeHtml(selection.label)}</li>`).join('');
        reviewStatus.textContent = '';
        overlay.hidden = false;
        root.classList.add('lpe-review-open');
        $('#lpe_card_review_close').focus();
    }

    function closeReview(result) {
        overlay.hidden = true;
        root.classList.remove('lpe-review-open');
        reviewStatus.textContent = '';
        lastFocus?.focus?.();
        return result;
    }

    function onFormSubmit(event) {
        event.preventDefault();
        try {
            const submission = workflow.submit(readDraft());
            $('#lpe_card_form_error').hidden = true;
            onSubmit?.(submission);
            openReview(submission);
        } catch (error) {
            const errorBox = $('#lpe_card_form_error');
            errorBox.textContent = error.message;
            errorBox.hidden = false;
        }
    }

    async function onQueueReview() {
        if (!reviewEnabled.checked) {
            workflow.dismissReview();
            closeReview();
            return;
        }
        const focus = REVIEW_FOCUS_OPTIONS
            .filter((option) => $(`[data-review-focus="${option.id}"]`).checked)
            .map((option) => option.id);
        queueButton.disabled = true;
        skipButton.disabled = true;
        reviewStatus.textContent = 'Queueing AI review…';
        try {
            const result = await workflow.requestReview({ focus, customNotes: $('#lpe_card_review_notes').value });
            closeReview();
            return result;
        } catch (error) {
            reviewStatus.textContent = `Review could not be queued: ${error.message}`;
        } finally {
            queueButton.disabled = false;
            skipButton.disabled = false;
        }
    }

    function onSkipReview() {
        closeReview(workflow.dismissReview());
    }

    function onKeydown(event) {
        if (event.key === 'Escape' && !overlay.hidden && !queueButton.disabled) onSkipReview();
    }

    form.addEventListener('submit', onFormSubmit);
    form.addEventListener('change', syncSelectionCount);
    form.addEventListener('input', syncSelectionCount);
    reviewEnabled.addEventListener('change', syncReviewEnabled);
    queueButton.addEventListener('click', onQueueReview);
    skipButton.addEventListener('click', onSkipReview);
    $('#lpe_card_export').addEventListener('click', onExportClick);
    $('#lpe_card_review_close').addEventListener('click', onSkipReview);
    $('#lpe_creator_close').addEventListener('click', () => onClose?.());
    root.addEventListener('keydown', onKeydown);
    syncSelectionCount();
    syncReviewEnabled();

    return {
        openReview,
        exportPortable: onExportClick,
        exportCard: onCardExport,
        getState: workflow.getState,
        destroy() {
            for (const [button, handler] of exportButtons) button.removeEventListener('click', handler);
            $('#lpe_card_export').removeEventListener('click', onExportClick);
            form.removeEventListener('submit', onFormSubmit);
            form.removeEventListener('change', syncSelectionCount);
            form.removeEventListener('input', syncSelectionCount);
            reviewEnabled.removeEventListener('change', syncReviewEnabled);
            queueButton.removeEventListener('click', onQueueReview);
            skipButton.removeEventListener('click', onSkipReview);
            root.removeEventListener('keydown', onKeydown);
            root.replaceChildren();
        },
    };
}

const mountedStudios = new WeakMap();

export function mountCreatorStudio({
    document: documentRef = globalThis.document,
    initialDraft,
    saveSubmission,
    queueReview,
    onSubmit,
    onReviewQueued,
    onExport,
    onMount,
    MutationObserver: Observer = documentRef?.defaultView?.MutationObserver,
} = {}) {
    if (!documentRef?.body) throw new Error('Card Making requires a document body.');
    const existingStudio = mountedStudios.get(documentRef);
    if (existingStudio) return existingStudio;

    const sidebar = documentRef.createElement('aside');
    sidebar.id = 'lpe_creator_rail';
    sidebar.className = 'lpe-creator-rail';
    sidebar.setAttribute('aria-label', 'Creator Studio Navigation');

    const button = documentRef.createElement('button');
    button.id = 'lpe_card_making_button';
    button.type = 'button';
    button.className = 'lpe-creator-sidebar-button';
    button.setAttribute('aria-label', 'Card Making');
    button.setAttribute('aria-controls', 'lpe_creator_studio');
    button.setAttribute('aria-expanded', 'false');
    button.title = 'Card Making — Creator Studio';
    button.innerHTML = '<span class="lpe-rail-glyph lpe-ornament" aria-hidden="true">✦</span><span class="lpe-rail-tip">Card Making</span>';

    const root = documentRef.createElement('section');
    root.id = 'lpe_creator_studio';
    root.className = 'lpe-creator-studio';
    root.setAttribute('aria-label', 'Creator Studio — Card Making');
    root.hidden = true;

    function close() {
        root.hidden = true;
        root.classList.remove('is-open');
        button.setAttribute('aria-expanded', 'false');
    }

    function open() {
        root.hidden = false;
        root.classList.add('is-open');
        button.setAttribute('aria-expanded', 'true');
        root.querySelector('#lpe_card_title')?.focus();
    }

    const studio = mountCardMakingStudio({
        root,
        document: documentRef,
        initialDraft,
        saveSubmission,
        queueReview,
        onSubmit,
        onReviewQueued,
        onExport,
        onClose: close,
    });
    function toggle() {
        if (root.hidden) open();
        else close();
    }

    let lastRailMode;
    function reconcileLauncher() {
        const body = documentRef.body;
        if (!body) return;
        const railNav = documentRef.querySelector('#lpe_rail:not([hidden]) .lpe-rail-nav');
        const target = railNav ?? sidebar;
        if (root.parentNode !== body) body.append(root);
        if (!railNav && sidebar.parentNode !== body) body.append(sidebar);
        if (button.parentNode !== target) target.append(button);
        if (railNav) sidebar.remove();

        const inRail = Boolean(railNav);
        if (inRail !== lastRailMode) {
            lastRailMode = inRail;
            onMount?.(inRail);
        }
    }

    button.addEventListener('click', toggle);
    reconcileLauncher();
    const observer = Observer ? new Observer(reconcileLauncher) : null;
    observer?.observe(documentRef.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden'],
    });

    const mounted = {
        button,
        root,
        open,
        close,
        getState: studio.getState,
        exportPortable: studio.exportPortable,
        exportCard: studio.exportCard,
        destroy() {
            observer?.disconnect();
            button.removeEventListener('click', toggle);
            studio.destroy();
            button.remove();
            root.remove();
            sidebar.remove();
            mountedStudios.delete(documentRef);
        },
    };
    mountedStudios.set(documentRef, mounted);
    return mounted;
}
