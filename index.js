import { createCreatorStudioV2Bridge } from './src/v2Adapter.js';

const MODULE_NAME = 'lpe_creator_studio';
const DISPLAY_TITLE = 'LPE Creator Studio';
const MAX_SAVED_SUBMISSIONS = 20;

function getContext() {
    try {
        return globalThis.SillyTavern?.getContext?.() ?? {};
    } catch {
        return {};
    }
}

function getStudioSettings() {
    const context = getContext();
    if (!context.extensionSettings) return {};
    if (!context.extensionSettings[MODULE_NAME]) context.extensionSettings[MODULE_NAME] = {};
    return context.extensionSettings[MODULE_NAME];
}

function saveSubmission(submission) {
    const settings = getStudioSettings();
    settings.lastCardSubmission = submission;
    settings.cardSubmissions = [submission, ...(settings.cardSubmissions ?? [])].slice(0, MAX_SAVED_SUBMISSIONS);
    getContext().saveSettingsDebounced?.();
}

async function queueReview(payload, formatReviewPrompt, v2Bridge, resolveIdentity) {
    const context = getContext();
    const generate = context.generateQuietPrompt ?? globalThis.generateQuietPrompt;
    if (typeof generate !== 'function') {
        throw new Error('SillyTavern quiet generation is unavailable. Your card request remains saved; try again when a chat API is connected.');
    }
    let identity;
    if (v2Bridge) {
        try { identity = resolveIdentity(); }
        catch (error) { console.warn(`[${DISPLAY_TITLE}] Could not bind v2 review chat.`, error.message); }
    }
    const raw = await generate({ quietPrompt: formatReviewPrompt(payload) });
    if (!identity || typeof raw !== 'string') return raw;
    try { return v2Bridge.runQuietReview({ identity, rawReviewText: raw }).visibleText; }
    catch (error) {
        console.warn(`[${DISPLAY_TITLE}] v2 review parsing failed.`, error.message);
        return raw;
    }
}

function notify(message, type = 'info') {
    globalThis.toastr?.[type]?.(message, DISPLAY_TITLE);
}

let startup;

function start() {
    startup ??= initialize().catch((error) => {
        console.error(`[${DISPLAY_TITLE}] Initialization failed.`, error);
    });
}

async function initialize() {
    const [{ mountCreatorStudio }, { formatReviewPrompt }, tools, compiler] = await Promise.all([
        import('./src/cardMakingUi.js'),
        import('./src/cardMaking.js'),
        import('./src/authoringTools.js'),
        import('./src/cardCompiler.js'),
    ]);
    const v2Api = globalThis.__lpeV2Api;
    function resolveIdentity() {
        const chat = getContext().chat;
        if (Array.isArray(chat) && chat.length) return v2Api?.bindMessage?.(chat.length - 1);
    }

    let v2Bridge;
    if (v2Api?.version === 2) {
        try { v2Bridge = createCreatorStudioV2Bridge({ v2Api, resolveIdentity }); }
        catch (error) { console.warn(`[${DISPLAY_TITLE}] v2 initialization failed.`, error.message); }
    }
    const mounted = mountCreatorStudio({
        initialDraft: getStudioSettings().cardDraft ?? undefined,
        saveSubmission,
        queueReview: (payload) => queueReview(payload, formatReviewPrompt, v2Bridge, resolveIdentity),
        onSubmit: () => notify('Card request saved. Choose whether to queue an AI review.', 'success'),
        onReviewQueued: () => notify('AI review completed. The original request remains saved in Creator Studio.', 'success'),
        onExport: (text, meta) => {
            if (meta?.kind) {
                notify(`Exported ${meta.filename}.`, 'success');
                return;
            }
            getStudioSettings().lastPortableExport = text;
            getContext().saveSettingsDebounced?.();
            notify('Portable JSON export ready. Copy it from the export box.', 'success');
        },
        onMount: (inRail) => console.info(`[${DISPLAY_TITLE}] Card Making mounted ${inRail ? 'in the LPE rail' : 'in the standalone launcher'}.`),
    });
    const api = Object.freeze({
        ...(v2Bridge ? { v2: v2Bridge } : {}),
        queueReview: payload => queueReview(payload, formatReviewPrompt, v2Bridge, resolveIdentity),
        previewText: tools.buildInertPreviewText,
        compileCard: compiler.compileCard,
        exportV2Json: compiler.exportV2Json,
        exportV3Png: compiler.exportV3Png,
        exportProject: compiler.exportProject,
        exportPackage: compiler.exportPackage,
        applyMvuUpdate: compiler.applyMvuUpdate,
        checkDependencies: tools.checkStaticDependencies,
        exportPortableJson: tools.exportPortableJson,
        parsePortableJson: tools.parsePortableJson,
        replayFixture: tools.replayFixture,
    });
    globalThis.__lpeCreatorStudioApi = api;
    globalThis.__lpeCreatorStudioDispose = () => {
        v2Bridge?.dispose();
        mounted?.destroy?.();
        if (globalThis.__lpeCreatorStudioApi === api) {
            delete globalThis.__lpeCreatorStudioApi;
            delete globalThis.__lpeCreatorStudioDispose;
        }
    };
}

console.info(`[${DISPLAY_TITLE}] Initializing Card Making.`);
if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
}
