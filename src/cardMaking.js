export const CARD_OPTIONS = Object.freeze([
    Object.freeze({ id: 'worldPremise', label: 'World & premise', description: 'Setting, history, tone, and central conflict.' }),
    Object.freeze({ id: 'characters', label: 'Characters', description: 'Protagonist, supporting cast, goals, and relationships.' }),
    Object.freeze({ id: 'rulesMechanics', label: 'Rules & mechanics', description: 'World rules, progression, constraints, and dice or resource systems.' }),
    Object.freeze({ id: 'openingScene', label: 'Opening scene', description: 'A playable first message and immediate story hook.' }),
    Object.freeze({ id: 'gameUi', label: 'Interactive UI', description: 'Optional choices and compact in-character controls.' }),
    Object.freeze({ id: 'statusTracker', label: 'Status tracker', description: 'Location, time, inventory, health, and other useful state.' }),
]);

export const REVIEW_FOCUS_OPTIONS = Object.freeze([
    Object.freeze({ id: 'clarity', label: 'Clarity & consistency' }),
    Object.freeze({ id: 'characters', label: 'Character depth & voice' }),
    Object.freeze({ id: 'world', label: 'World-building & premise' }),
    Object.freeze({ id: 'mechanics', label: 'Rules & mechanical balance' }),
    Object.freeze({ id: 'opening', label: 'Opening hook & playability' }),
    Object.freeze({ id: 'ui', label: 'UI & status readability' }),
]);

export const DEFAULT_DRAFT = Object.freeze({
    title: '',
    selections: Object.freeze(Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, true]))),
    customNotes: '',
});

const OPTION_IDS = new Set(CARD_OPTIONS.map((option) => option.id));
const FOCUS_IDS = new Set(REVIEW_FOCUS_OPTIONS.map((option) => option.id));

export function normalizeDraft(draft = {}) {
    const incoming = draft.selections && typeof draft.selections === 'object' ? draft.selections : {};
    return {
        title: String(draft.title ?? '').trim(),
        selections: Object.fromEntries(CARD_OPTIONS.map((option) => [
            option.id,
            Object.hasOwn(incoming, option.id) ? Boolean(incoming[option.id]) : true,
        ])),
        customNotes: String(draft.customNotes ?? '').trim(),
    };
}

export function getActiveSelections(draft) {
    const normalized = normalizeDraft(draft);
    return CARD_OPTIONS.filter((option) => normalized.selections[option.id]);
}

export function compileCardSubmission(draft, submittedAt = new Date().toISOString()) {
    const normalized = normalizeDraft(draft);
    const activeSelections = getActiveSelections(normalized);
    if (!activeSelections.length) {
        throw new Error('Select at least one card component before submitting.');
    }

    return {
        schemaVersion: 1,
        submittedAt,
        title: normalized.title || 'Untitled Card',
        activeSelections: activeSelections.map(({ id, label }) => ({ id, label })),
        sections: Object.fromEntries(activeSelections.map((option) => [
            option.id,
            { label: option.label, instructions: option.description },
        ])),
        customNotes: normalized.customNotes,
    };
}

export function buildReviewPayload(submission, review = {}) {
    const focus = Array.isArray(review.focus)
        ? [...new Set(review.focus.filter((id) => FOCUS_IDS.has(id)))]
        : [];
    return {
        type: 'lpe-card-review',
        schemaVersion: 1,
        submission: structuredClone(submission),
        activeSelections: submission.activeSelections.map((selection) => ({ ...selection })),
        improvement: {
            focus,
            focusLabels: REVIEW_FOCUS_OPTIONS.filter((option) => focus.includes(option.id)).map((option) => option.label),
            customNotes: String(review.customNotes ?? '').trim(),
        },
    };
}

export function formatReviewPrompt(payload) {
    const selected = payload.activeSelections.map((selection) => `- ${selection.label}`).join('\n');
    const focus = payload.improvement.focusLabels.length
        ? payload.improvement.focusLabels.map((label) => `- ${label}`).join('\n')
        : '- General review of the active selections';
    return [
        'Review and improve this character card request. Preserve every explicitly requested constraint and only develop the active sections.',
        '',
        `Card title: ${payload.submission.title}`,
        'Active card sections:',
        selected,
        'Improvement focus:',
        focus,
        `Original custom notes: ${payload.submission.customNotes || '(none)'}`,
        `Improvement notes: ${payload.improvement.customNotes || '(none)'}`,
        '',
        'Return a concrete improved card draft, followed by a short list of the changes you made.',
    ].join('\n');
}

export function createCardMakingWorkflow({ saveSubmission, queueReview, now = () => new Date().toISOString() } = {}) {
    let submission = null;
    let reviewOpen = false;
    let queuing = false;

    return {
        submit(draft) {
            if (queuing) throw new Error('Wait for the current review request to finish.');
            submission = compileCardSubmission(draft, now());
            saveSubmission?.(structuredClone(submission));
            reviewOpen = true;
            return structuredClone(submission);
        },
        dismissReview() {
            if (queuing) return { status: 'busy', submission: structuredClone(submission) };
            reviewOpen = false;
            return { status: 'skipped', submission: structuredClone(submission) };
        },
        async requestReview(review) {
            if (!submission) throw new Error('Submit a card before requesting a review.');
            if (queuing) return { status: 'busy', submission: structuredClone(submission) };
            queuing = true;
            try {
                const payload = buildReviewPayload(submission, review);
                const result = typeof queueReview === 'function' ? await queueReview(payload) : null;
                reviewOpen = false;
                return { status: 'queued', payload, result, submission: structuredClone(submission) };
            } finally {
                queuing = false;
            }
        },
        getState() {
            return { submission: structuredClone(submission), reviewOpen, queuing };
        },
    };
}
