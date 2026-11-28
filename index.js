import { formatReviewPrompt } from './src/cardMaking.js';
import { mountCreatorStudio } from './src/cardMakingUi.js';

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

async function queueReview(payload) {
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

function start() {
    if (document.getElementById('lpe_card_making_button')) return;
    const settings = getStudioSettings();
    mountCreatorStudio({
        initialDraft: settings.cardDraft,
        saveSubmission,
        queueReview,
        onSubmit: () => notify('Card request saved. Choose whether to queue an AI review.', 'success'),
        onReviewQueued: () => notify('AI review completed. The original request remains saved in Creator Studio.', 'success'),
    });
}

if (globalThis.jQuery) globalThis.jQuery(start);
else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
