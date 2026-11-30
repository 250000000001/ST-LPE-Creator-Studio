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

async function queueReview(payload, formatReviewPrompt) {
    const context = getContext();
    const generate = context.generateQuietPrompt ?? globalThis.generateQuietPrompt;
    if (typeof generate !== 'function') {
        throw new Error('SillyTavern quiet generation is unavailable. Your card request remains saved; try again when a chat API is connected.');
    }
    return generate({ quietPrompt: formatReviewPrompt(payload) });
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
    const [{ mountCreatorStudio }, { formatReviewPrompt }] = await Promise.all([
        import('./src/cardMakingUi.js'),
        import('./src/cardMaking.js'),
    ]);
    mountCreatorStudio({
        initialDraft: getStudioSettings().cardDraft ?? undefined,
        saveSubmission,
        queueReview: (payload) => queueReview(payload, formatReviewPrompt),
        onSubmit: () => notify('Card request saved. Choose whether to queue an AI review.', 'success'),
        onReviewQueued: () => notify('AI review completed. The original request remains saved in Creator Studio.', 'success'),
        onMount: (inRail) => console.info(`[${DISPLAY_TITLE}] Card Making mounted ${inRail ? 'in the LPE rail' : 'in the standalone launcher'}.`),
    });
}

console.info(`[${DISPLAY_TITLE}] Initializing Card Making.`);
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
