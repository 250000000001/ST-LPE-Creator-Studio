import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { CARD_OPTIONS, compileCardSubmission } from '../src/cardMaking.js';
import { CREATOR_STUDIO_MANIFEST } from '../src/v2Adapter.js';
import {
    PORTABLE_FORMAT,
    buildInertPreviewText,
    checkManifestDependencies,
    checkStaticDependencies,
    exportPortableJson,
    fnv1a32,
    parsePortableJson,
    replayFixture,
    satisfiesCaret,
    stableStringify,
    toInertText,
} from '../src/authoringTools.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const fixtures = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/replay-fixtures.json'), 'utf8'));
const allOff = Object.fromEntries(CARD_OPTIONS.map((option) => [option.id, false]));

test('inert preview keeps markup literal and strips control and bidi characters', () => {
    const text = buildInertPreviewText({
        title: '<b>Bold</b>',
        selections: { ...allOff, characters: true },
        customNotes: 'a\u0000b\u202Ec <script>x()</script>',
    });
    assert.match(text, /^# <b>Bold<\/b>/);
    assert.match(text, /## Characters/);
    assert.doesNotMatch(text, /## World/);
    assert.ok(text.includes('<script>x()</script>'));
    assert.ok(!text.includes('\u0000') && !text.includes('\u202E'));
    assert.ok(text.includes('ab\uFFFDc'));
    assert.match(toInertText('x'.repeat(20), 5), /^x{5}… \[truncated 15 chars\]$/);
    assert.match(buildInertPreviewText({ selections: allOff }), /no card components selected/);
});

test('static checks report section dependencies, macros, active content, and external refs', () => {
    const clean = checkStaticDependencies({});
    assert.deepEqual(clean, { ok: true, errors: 0, warnings: 0, issues: [] });

    const report = checkStaticDependencies({
        selections: { ...allOff, openingScene: true },
        customNotes: 'Meet {{char}} in {{scenario}} {{user}}. See http://a.test/x and url(evil)',
    });
    assert.equal(report.ok, true);
    assert.deepEqual(report.issues.map((issue) => issue.code), ['MISSING_DEPENDENCY', 'MACRO_REQUIRES_SECTION', 'MACRO_REQUIRES_SECTION', 'EXTERNAL_REFERENCE']);
    assert.deepEqual(report.issues[0].requires, ['worldPremise', 'characters']);
    assert.deepEqual(report.issues.at(-1).refs, ['http://a.test/x', 'url(']);

    const empty = checkStaticDependencies({ selections: allOff });
    assert.equal(empty.ok, false);
    assert.equal(empty.issues[0].code, 'NO_SECTIONS');
});

test('manifest dependency checks are static and support caret ranges', () => {
    assert.deepEqual(checkManifestDependencies(CREATOR_STUDIO_MANIFEST, {}), { ok: true, issues: [] });
    const result = checkManifestDependencies(
        { requires: { core: '^2.1.0', missing: '*', exact: '1.0.0' }, conflicts: ['old'] },
        { core: '3.0.0', exact: '1.0.0', old: '0.1.0' },
    );
    assert.deepEqual(result.issues.map((issue) => issue.code), ['VERSION_MISMATCH', 'MISSING_PACKAGE', 'CONFLICT']);
    assert.equal(satisfiesCaret('2.3.0', '^2.1.4'), true);
    assert.equal(satisfiesCaret('2.1.3', '^2.1.4'), false);
    assert.equal(satisfiesCaret('2.0.0-beta.2', '^2.0.0-beta.1'), true);
    assert.equal(satisfiesCaret('nonsense', '^1.0.0'), false);
});

test('portable JSON export is deterministic, verifiable, and round-trips', () => {
    const draft = { title: 'Ash & Ivy', selections: { ...allOff, worldPremise: true, characters: true }, customNotes: 'Ünïcode ✦ notes' };
    const options = { exportedAt: '2026-12-01T00:00:00.000Z' };
    const text = exportPortableJson(draft, options);
    assert.equal(text, exportPortableJson(draft, options));
    const bundle = JSON.parse(text);
    assert.equal(bundle.format, PORTABLE_FORMAT);
    assert.equal(bundle.formatVersion, 1);
    assert.deepEqual(bundle.card.activeSelections, ['worldPremise', 'characters']);
    assert.equal(bundle.checksum, `fnv1a32:${fnv1a32(stableStringify(bundle.card))}`);
    assert.deepEqual(Object.keys(bundle), [...Object.keys(bundle)].sort());

    const restored = parsePortableJson(text);
    assert.deepEqual(restored, compileCardSubmission(draft, options.exportedAt));
    const fromSubmission = exportPortableJson(restored, options);
    assert.equal(fromSubmission, text);

    const tampered = JSON.parse(text);
    tampered.card.customNotes = 'changed';
    assert.throws(() => parsePortableJson(JSON.stringify(tampered)), /checksum mismatch/);
    assert.throws(() => parsePortableJson('{nope'), /not valid JSON/);
    assert.throws(() => parsePortableJson(JSON.stringify({ ...bundle, format: 'other' })), /Unsupported portable export format/);
    assert.throws(() => parsePortableJson(JSON.stringify({ ...bundle, formatVersion: 9 })), /version: 9/);
    const unknown = { ...bundle, card: { ...bundle.card, activeSelections: ['worldPremise', 'hack'] } };
    unknown.checksum = `fnv1a32:${fnv1a32(stableStringify(unknown.card))}`;
    assert.throws(() => parsePortableJson(JSON.stringify(unknown)), /Unknown card components: hack/);
    assert.throws(() => exportPortableJson({ selections: allOff }), /at least one/);
    assert.equal(fnv1a32(''), '811c9dc5');
});

for (const fixture of fixtures) {
    test(`fixture replay: ${fixture.name}`, async () => {
        const result = await replayFixture(fixture);
        assert.deepEqual(result.mismatches, [], JSON.stringify(result.mismatches, null, 2));
        assert.equal(result.ok, true);
        assert.equal(result.transcript.saved.length, result.transcript.submission ? 1 : 0);
    });
}

test('fixture replay reports mismatches instead of throwing', async () => {
    const result = await replayFixture({
        name: 'wrong',
        draft: {},
        expect: { activeSelectionIds: ['characters'], queuedCount: 3, previewIncludes: ['missing text'], previewExcludes: ['## Characters'] },
    });
    assert.equal(result.ok, false);
    assert.deepEqual(result.mismatches.map((item) => item.field), ['activeSelectionIds', 'queuedCount', 'previewIncludes', 'previewExcludes']);
    await assert.rejects(() => replayFixture(null), TypeError);
});
