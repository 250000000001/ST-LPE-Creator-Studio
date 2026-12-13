import {
    CARD_OPTIONS,
    compileCardSubmission,
    createCardMakingWorkflow,
    getActiveSelections,
    normalizeDraft,
} from './cardMaking.js';

export const PORTABLE_FORMAT = 'lpe-creator-studio.card-request';
export const PORTABLE_FORMAT_VERSION = 1;
export const GENERATOR = Object.freeze({ id: 'st-lpe-creator-studio', version: '1.0.0' });
export const MAX_PREVIEW_FIELD_LENGTH = 4000;

const OPTION_BY_ID = new Map(CARD_OPTIONS.map((option) => [option.id, option]));

// Section dependency rules: an active section should be backed by at least one of `anyOf`.
export const SECTION_DEPENDENCIES = Object.freeze([
    Object.freeze({ section: 'openingScene', anyOf: Object.freeze(['worldPremise', 'characters']) }),
    Object.freeze({ section: 'gameUi', anyOf: Object.freeze(['openingScene']) }),
    Object.freeze({ section: 'statusTracker', anyOf: Object.freeze(['rulesMechanics', 'openingScene']) }),
]);

// Macros that only make sense when a particular section is active.
const MACRO_SECTIONS = Object.freeze({ char: 'characters', personality: 'characters', scenario: 'worldPremise' });

const ACTIVE_CONTENT_PATTERNS = Object.freeze([
    /<\s*script\b/i, /<\s*iframe\b/i, /<\s*object\b/i, /<\s*embed\b/i, /<\s*style\b/i,
    /\bon[a-z]+\s*=/i, /javascript\s*:/i, /\beval\s*\(/i, /\bimport\s*\(/i,
]);
const EXTERNAL_PATTERNS = Object.freeze([/\bhttps?:\/\/[^\s"'<>]+/gi, /@import\b/gi, /\burl\s*\(/gi, /\bdata:[a-z]+\/[a-z0-9.+-]+/gi]);

/** Make arbitrary text safe to display as plain text: no controls, no bidi tricks, bounded length. */
export function toInertText(value, maxLength = MAX_PREVIEW_FIELD_LENGTH) {
    let text = String(value ?? '')
        .replace(/\r\n?/g, '\n')
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        .replace(/[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g, '\uFFFD');
    if (text.length > maxLength) text = `${text.slice(0, maxLength)}… [truncated ${text.length - maxLength} chars]`;
    return text;
}

/**
 * Build a plain-text preview of a draft. The result is meant to be assigned via
 * `textContent` only: markup, macros, and scripts stay literal and are never parsed
 * or executed, so no iframe sandbox is needed.
 */
export function buildInertPreviewText(draft) {
    const normalized = normalizeDraft(draft);
    const active = getActiveSelections(normalized);
    const lines = [`# ${toInertText(normalized.title || 'Untitled Card', 200)}`, ''];
    if (!active.length) lines.push('(no card components selected)');
    for (const option of active) lines.push(`## ${option.label}`, option.description, '');
    lines.push('## Custom notes', normalized.customNotes ? toInertText(normalized.customNotes) : '(none)');
    return lines.join('\n');
}

function scanText(field, text, issues) {
    if (!text) return;
    if (ACTIVE_CONTENT_PATTERNS.some((pattern) => pattern.test(text))) {
        issues.push({ severity: 'warning', code: 'ACTIVE_CONTENT', field, message: `${field} contains markup or script-like text. It stays inert in preview and export, but hosts may treat it differently.` });
    }
    const external = new Set();
    for (const pattern of EXTERNAL_PATTERNS) for (const match of text.matchAll(pattern)) external.add(match[0]);
    if (external.size) {
        issues.push({ severity: 'warning', code: 'EXTERNAL_REFERENCE', field, refs: [...external].sort(), message: `${field} references external resources that are not bundled in a portable export.` });
    }
    if (/[\u202A-\u202E\u2066-\u2069]/.test(text)) {
        issues.push({ severity: 'warning', code: 'BIDI_CONTROL', field, message: `${field} contains bidirectional control characters; they are replaced in the preview.` });
    }
}

/** Static (no execution, no network) dependency and portability checks for a draft. */
export function checkStaticDependencies(draft) {
    const normalized = normalizeDraft(draft);
    const active = new Set(getActiveSelections(normalized).map((option) => option.id));
    const issues = [];
    if (!active.size) issues.push({ severity: 'error', code: 'NO_SECTIONS', message: 'Select at least one card component.' });

    for (const rule of SECTION_DEPENDENCIES) {
        if (active.has(rule.section) && !rule.anyOf.some((id) => active.has(id))) {
            const needs = rule.anyOf.map((id) => OPTION_BY_ID.get(id).label).join(' or ');
            issues.push({ severity: 'warning', code: 'MISSING_DEPENDENCY', section: rule.section, requires: [...rule.anyOf], message: `${OPTION_BY_ID.get(rule.section).label} works best with ${needs}.` });
        }
    }

    const text = `${normalized.title}\n${normalized.customNotes}`;
    const seenMacros = new Set();
    for (const [, rawName] of text.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/gi)) {
        const name = rawName.toLowerCase();
        const section = MACRO_SECTIONS[name];
        if (!section || seenMacros.has(name) || active.has(section)) continue;
        seenMacros.add(name);
        issues.push({ severity: 'warning', code: 'MACRO_REQUIRES_SECTION', macro: name, section, message: `{{${name}}} is used but ${OPTION_BY_ID.get(section).label} is not selected.` });
    }

    scanText('Title', normalized.title, issues);
    scanText('Custom notes', normalized.customNotes, issues);
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    return { ok: errors === 0, errors, warnings: issues.length - errors, issues };
}

/** Static check of a v2-style manifest against installed packages ({ id: version }). */
export function checkManifestDependencies(manifest = {}, installed = {}) {
    const issues = [];
    for (const [id, range] of Object.entries(manifest.requires ?? {})) {
        if (!Object.hasOwn(installed, id)) issues.push({ severity: 'error', code: 'MISSING_PACKAGE', id, range, message: `Requires ${id} ${range}.` });
        else if (!satisfiesCaret(installed[id], range)) issues.push({ severity: 'error', code: 'VERSION_MISMATCH', id, range, installed: installed[id], message: `${id} ${installed[id]} does not satisfy ${range}.` });
    }
    for (const id of manifest.conflicts ?? []) {
        if (Object.hasOwn(installed, id)) issues.push({ severity: 'error', code: 'CONFLICT', id, message: `Conflicts with installed ${id}.` });
    }
    return { ok: issues.length === 0, issues };
}

function parseVersion(version) {
    const match = String(version ?? '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
    return match ? match.slice(1).map(Number) : null;
}

/** Minimal range support: '*', exact 'x.y.z', or caret '^x.y.z' (prerelease tags ignored). */
export function satisfiesCaret(version, range) {
    const spec = String(range ?? '*').trim();
    if (spec === '*' || spec === '') return true;
    const have = parseVersion(version);
    const want = parseVersion(spec.replace(/^[\^=]/, ''));
    if (!have || !want) return false;
    if (!spec.startsWith('^')) return have.every((part, index) => part === want[index]);
    if (have[0] !== want[0]) return false;
    for (let index = 0; index < 3; index += 1) {
        if (have[index] !== want[index]) return have[index] > want[index];
    }
    return true;
}

export function stableStringify(value, space) {
    const sort = (input) => {
        if (Array.isArray(input)) return input.map(sort);
        if (input && typeof input === 'object') {
            return Object.fromEntries(Object.keys(input).sort().map((key) => [key, sort(input[key])]));
        }
        return input;
    };
    return JSON.stringify(sort(value), null, space);
}

/** FNV-1a 32-bit. Integrity check against accidental edits only; not cryptographic. */
export function fnv1a32(text) {
    let hash = 0x811c9dc5;
    for (const byte of new TextEncoder().encode(String(text))) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash.toString(16).padStart(8, '0');
}

function cardFromSubmission(submission) {
    return {
        title: submission.title,
        submittedAt: submission.submittedAt,
        activeSelections: submission.activeSelections.map((selection) => selection.id),
        sections: structuredClone(submission.sections),
        customNotes: submission.customNotes,
    };
}

/** Export a submission (or draft) as host-independent, deterministic JSON text. */
export function exportPortableJson(input, { exportedAt = new Date().toISOString(), submittedAt = exportedAt } = {}) {
    const submission = input?.schemaVersion === 1 && Array.isArray(input.activeSelections)
        ? compileCardSubmission({
            title: input.title === 'Untitled Card' ? '' : input.title,
            selections: Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, input.activeSelections.some((item) => item.id === option.id)])),
            customNotes: input.customNotes,
        }, input.submittedAt)
        : compileCardSubmission(input, submittedAt);
    const card = cardFromSubmission(submission);
    const report = checkStaticDependencies({
        title: submission.title,
        selections: Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, card.activeSelections.includes(option.id)])),
        customNotes: submission.customNotes,
    });
    return stableStringify({
        format: PORTABLE_FORMAT,
        formatVersion: PORTABLE_FORMAT_VERSION,
        generator: { ...GENERATOR },
        exportedAt,
        card,
        checks: { errors: report.errors, warnings: report.warnings, codes: [...new Set(report.issues.map((issue) => issue.code))].sort() },
        checksum: `fnv1a32:${fnv1a32(stableStringify(card))}`,
    }, 2);
}

/** Parse and verify portable JSON, returning a normalized submission. Throws on any mismatch. */
export function parsePortableJson(text) {
    let bundle;
    try { bundle = JSON.parse(String(text)); }
    catch { throw new Error('Portable export is not valid JSON.'); }
    if (bundle?.format !== PORTABLE_FORMAT) throw new Error('Unsupported portable export format.');
    if (bundle.formatVersion !== PORTABLE_FORMAT_VERSION) throw new Error(`Unsupported portable export version: ${bundle.formatVersion}`);
    const card = bundle.card;
    if (!card || !Array.isArray(card.activeSelections)) throw new Error('Portable export is missing card data.');
    if (bundle.checksum !== `fnv1a32:${fnv1a32(stableStringify(card))}`) throw new Error('Portable export checksum mismatch.');
    const unknown = card.activeSelections.filter((id) => !OPTION_BY_ID.has(id));
    if (unknown.length) throw new Error(`Unknown card components: ${unknown.join(', ')}`);
    return compileCardSubmission({
        title: card.title === 'Untitled Card' ? '' : card.title,
        selections: Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, card.activeSelections.includes(option.id)])),
        customNotes: card.customNotes,
    }, card.submittedAt);
}

function includesAll(haystack, needles = []) {
    return needles.filter((needle) => !haystack.includes(needle));
}

/**
 * Replay a recorded fixture through the real workflow with an offline review stub.
 * Fixture: { name, now, draft, review?, expect? }. Nothing is sent over the network.
 */
export async function replayFixture(fixture, { reviewResult = { replayed: true } } = {}) {
    if (!fixture || typeof fixture !== 'object') throw new TypeError('Fixture must be an object.');
    const now = fixture.now ?? '2026-01-01T00:00:00.000Z';
    const saved = [];
    const queued = [];
    const workflow = createCardMakingWorkflow({
        now: () => now,
        saveSubmission: (submission) => saved.push(submission),
        queueReview: async (payload) => { queued.push(payload); return reviewResult; },
    });
    const transcript = {
        name: String(fixture.name ?? 'unnamed'),
        preview: buildInertPreviewText(fixture.draft),
        checks: checkStaticDependencies(fixture.draft),
        submission: null,
        submitError: null,
        exportJson: null,
        roundTrip: false,
        review: null,
        saved,
        queued,
    };
    try {
        transcript.submission = workflow.submit(fixture.draft ?? {});
    } catch (error) {
        transcript.submitError = error.message;
    }
    if (transcript.submission) {
        transcript.exportJson = exportPortableJson(transcript.submission, { exportedAt: now });
        const restored = parsePortableJson(transcript.exportJson);
        transcript.roundTrip = stableStringify(restored) === stableStringify(transcript.submission);
        transcript.review = fixture.review === undefined
            ? workflow.dismissReview()
            : await workflow.requestReview(fixture.review);
    }

    const expect = fixture.expect ?? {};
    const mismatches = [];
    const check = (label, actual, expected) => {
        if (expected !== undefined && stableStringify(actual) !== stableStringify(expected)) {
            mismatches.push({ field: label, expected, actual });
        }
    };
    check('activeSelectionIds', transcript.submission?.activeSelections.map((item) => item.id) ?? null, expect.activeSelectionIds);
    check('submitError', transcript.submitError, expect.submitError);
    check('issueCodes', transcript.checks.issues.map((issue) => issue.code), expect.issueCodes);
    check('checksOk', transcript.checks.ok, expect.checksOk);
    check('roundTrip', transcript.roundTrip, expect.roundTrip);
    check('reviewStatus', transcript.review?.status ?? null, expect.reviewStatus);
    check('reviewFocus', transcript.review?.payload?.improvement.focus ?? null, expect.reviewFocus);
    check('queuedCount', queued.length, expect.queuedCount);
    const missingPreview = includesAll(transcript.preview, expect.previewIncludes);
    if (missingPreview.length) mismatches.push({ field: 'previewIncludes', expected: missingPreview, actual: transcript.preview });
    const leakedPreview = (expect.previewExcludes ?? []).filter((needle) => transcript.preview.includes(needle));
    if (leakedPreview.length) mismatches.push({ field: 'previewExcludes', expected: [], actual: leakedPreview });

    return { ok: mismatches.length === 0, mismatches, transcript };
}
