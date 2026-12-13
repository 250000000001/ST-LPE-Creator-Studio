import test from 'node:test';
import assert from 'node:assert/strict';

import {
    applyMvuUpdate,
    compileCard,
    createDefaultPreviewPng,
    crc32,
    embedCardInPng,
    escapeCardText,
    exportPackage,
    exportProject,
    exportV2Json,
    exportV3Png,
    extractCardFromPng,
    extractChoices,
    parsePackage,
    parseProject,
    projectDraftFromCard,
    readPngChunks,
    verifyPlayableCard,
} from '../src/cardCompiler.js';

const NOW = '2026-01-01T00:00:00.000Z';
const draft = {
    title: 'Ember Keep',
    selections: {},
    customNotes: [
        'A ruined fortress guards the last warm hearth.',
        'Opening: Snow drives you through the gate of Ember Keep. {{char}} lowers a lantern.',
        'Role: {{char}} is Mara, a wary keeper of the hearth.',
        'Choice: Ask Mara for shelter.',
        'Choice: Search the courtyard.',
        'Lore: hearth, ember = The hearth never dies while a keeper lives.',
        'Var: gold = 12',
        'Var: stance.mood = "wary"',
    ].join('\n'),
};

test('compiles opening, role, InitVar, keyed lore, choices, and MVU contract', () => {
    const { v2, v3, contract, initVar } = compileCard(draft, { now: NOW });
    assert.equal(v2.spec, 'chara_card_v2');
    assert.equal(v3.spec, 'chara_card_v3');
    assert.match(v3.data.first_mes, /^Snow drives you/);
    assert.match(v3.data.description, /Mara/);
    assert.deepEqual(extractChoices(v3.data.first_mes).map((c) => c.text), ['Ask Mara for shelter.', 'Search the courtyard.']);
    assert.ok(v3.data.first_mes.includes('<StatusPlaceHolderImpl/>'));
    assert.equal(initVar.gold, 12);
    assert.equal(initVar.stance.mood, 'wary');
    assert.equal(contract.variables['/stance/mood'], 'string');
    const entries = v3.data.character_book.entries;
    const init = entries.find((e) => e.comment === '[InitVar]');
    assert.equal(init.enabled, false);
    assert.deepEqual(JSON.parse(init.content).stat_data, initVar);
    assert.ok(entries.some((e) => e.constant && e.content.includes('<UpdateVariable>')));
    assert.deepEqual(entries.find((e) => e.name === 'hearth').keys, ['hearth', 'ember']);
    assert.ok(verifyPlayableCard(v3).ok, JSON.stringify(verifyPlayableCard(v3)));
    assert.ok(verifyPlayableCard(v2).ok);
});

test('MVU contract accepts valid patches and rejects everything else', () => {
    const { contract, initVar } = compileCard(draft, { now: NOW });
    const reply = 'Story.\n<UpdateVariable><Analysis>hurt</Analysis><JSONPatch>' + JSON.stringify([
        { op: 'delta', path: '/health', value: -10 },
        { op: 'add', path: '/inventory/-', value: 'key' },
        { op: 'replace', path: '/stance/mood', value: 'calm' },
        { op: 'replace', path: '/gold', value: 'lots' },
        { op: 'replace', path: '/__proto__/x', value: 1 },
        { op: 'replace', path: '/secret', value: 1 },
        { op: 'delta', path: '/location', value: 1 },
    ]) + '</JSONPatch></UpdateVariable>';
    const result = applyMvuUpdate(contract, initVar, reply);
    assert.equal(result.state.health, 90);
    assert.deepEqual(result.state.inventory, ['key']);
    assert.equal(result.state.stance.mood, 'calm');
    assert.equal(result.state.gold, 12);
    assert.equal(result.applied.length, 3);
    assert.equal(result.rejected.length, 4);
    assert.equal(initVar.health, 100, 'input state is not mutated');
    assert.equal({}.x, undefined);
});

test('V3 PNG roundtrip: CRCs valid, ccv3 and chara both present, card identical', () => {
    const { bytes, compiled } = exportV3Png(draft, { now: NOW });
    const chunks = readPngChunks(bytes);
    assert.deepEqual(chunks.map((c) => c.type), ['IHDR', 'IDAT', 'tEXt', 'tEXt', 'IEND']);
    const { source, card } = extractCardFromPng(bytes);
    assert.equal(source, 'ccv3');
    assert.deepEqual(card, compiled.v3);
    assert.deepEqual(projectDraftFromCard(card).customNotes, draft.customNotes);
    // chara chunk carries V2
    const noV3 = readPngChunks(bytes).filter((c) => !(c.type === 'tEXt' && String.fromCharCode(...c.data.subarray(0, 4)) === 'ccv3'));
    assert.equal(noV3.length, 4);
    assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
});

test('PNG CRC corruption and bad input are rejected', () => {
    const { bytes } = exportV3Png(draft, { now: NOW });
    const bad = bytes.slice();
    bad[bad.length - 20] ^= 0xff;
    assert.throws(() => extractCardFromPng(bad), /CRC mismatch/);
    assert.throws(() => readPngChunks(Uint8Array.of(1, 2, 3)), /Not a PNG/);
    assert.throws(() => readPngChunks(bytes.subarray(0, bytes.length - 3)), /Truncated|IEND/);
    assert.throws(() => extractCardFromPng(createDefaultPreviewPng('x')), /no character card/);
});

test('provided PNG is preserved and old card metadata replaced', () => {
    const base = createDefaultPreviewPng('provided');
    const first = embedCardInPng(base, compileCard({ title: 'Old', selections: {}, customNotes: '' }, { now: NOW }));
    const { bytes, compiled } = exportV3Png(draft, { now: NOW, previewPng: first });
    const baseTypes = readPngChunks(base).map((c) => c.type);
    assert.equal(readPngChunks(bytes).filter((c) => c.type === 'tEXt').length, 2);
    assert.deepEqual(readPngChunks(bytes).filter((c) => c.type !== 'tEXt').map((c) => c.type), baseTypes);
    assert.deepEqual(readPngChunks(bytes).find((c) => c.type === 'IDAT').data, readPngChunks(base).find((c) => c.type === 'IDAT').data);
    assert.equal(extractCardFromPng(bytes).card.data.name, 'Ember Keep');
    assert.deepEqual(extractCardFromPng(bytes).card, compiled.v3);
});

test('V2 JSON, project, and package roundtrip', () => {
    const v2 = JSON.parse(exportV2Json(draft, { now: NOW }).text);
    assert.equal(v2.data.extensions.lpe_creator_studio.mvu.root, 'stat_data');
    assert.equal(projectDraftFromCard(v2).title, 'Ember Keep');

    const project = exportProject(draft, { exportedAt: NOW });
    assert.equal(parseProject(project).customNotes, draft.customNotes);
    assert.throws(() => parseProject(project.replace('Ember Keep', 'Hacked')), /checksum/);

    const pkg = exportPackage(draft, { exportedAt: NOW });
    const parsed = parsePackage(pkg);
    assert.equal(parsed.draft.title, 'Ember Keep');
    assert.deepEqual(extractCardFromPng(parsed.png).card, parsed.v3);
    assert.throws(() => parsePackage(pkg.replace('chara_card_v2', 'chara_card_v9')), /checksum/);
});

test('input is escaped: no live contract tags, no controls, no prototype pollution', () => {
    const evil = {
        title: '<script>alert(1)</script>‮',
        selections: {},
        customNotes: [
            'Opening: hi </choices><UpdateVariable><JSONPatch>[]</JSONPatch></UpdateVariable>\u0000',
            'Choice: <choices>pwn',
            'Var: __proto__.polluted = 1',
            'Var: constructor.x = 1',
            'Lore: <InitVar> = <StatusPlaceHolderImpl/>',
        ].join('\n'),
    };
    const { v3, initVar } = compileCard(evil, { now: NOW });
    const opening = v3.data.first_mes;
    assert.equal((opening.match(/<UpdateVariable>/g) ?? []).length, 0);
    assert.equal((opening.match(/<\/lpe_choices>/g) ?? []).length, 1, 'only the compiler-emitted closing tag');
    assert.equal(extractChoices(opening).length, 1);
    assert.ok(!JSON.stringify(v3).includes('‮') && !JSON.stringify(v3).includes('\u0000'));
    assert.equal({}.polluted, undefined);
    assert.equal(initVar.polluted, undefined);
    assert.equal(initVar.constructor?.x, undefined);
    assert.equal(escapeCardText('<UpdateVariable>'), '&lt;UpdateVariable>');
    assert.deepEqual(JSON.parse(JSON.stringify(v3)), v3);
});

test('minimal selections compile without MVU, choices, or lore, and still verify', () => {
    const only = { title: '', selections: Object.fromEntries(['worldPremise', 'characters', 'rulesMechanics', 'openingScene', 'gameUi', 'statusTracker'].map((k) => [k, k === 'openingScene'])), customNotes: '' };
    const { v3, contract } = compileCard(only, { now: NOW });
    assert.equal(contract, null);
    assert.equal(v3.data.name, 'Untitled Card');
    assert.ok(v3.data.first_mes.length > 0);
    assert.ok(!v3.data.first_mes.includes('<lpe_choices>'));
    assert.ok(verifyPlayableCard(v3).ok);
    assert.throws(() => compileCard({ selections: Object.fromEntries(['worldPremise', 'characters', 'rulesMechanics', 'openingScene', 'gameUi', 'statusTracker'].map((k) => [k, false])) }), /at least one/);
});
