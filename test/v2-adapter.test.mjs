import test from 'node:test';
import assert from 'node:assert/strict';
import { createHost } from '../../ST-LapisPhilosophorumEngine/src/v2/index.js';
import { CREATOR_STUDIO_MANIFEST, createCreatorStudioV2Bridge } from '../src/v2Adapter.js';

const owner = CREATOR_STUDIO_MANIFEST.id;
const identity = { chatId: 'studio', messageId: 'root', swipeId: 'a' };
const manifest = {
    id: 'sample-export', version: '1.0.0', digest: 'sha256:' + '0'.repeat(64), engine: '*',
    provides: [], requires: {}, conflicts: [], capabilities: [], scopes: [], schemas: [], overlays: [], uiMounts: [],
};

function setup() {
    const events = [];
    const { api } = createHost({ persist: event => events.push(event) });
    api.open(identity);
    const bridge = createCreatorStudioV2Bridge({ v2Api: api, resolveIdentity: () => identity });
    return { api, bridge, events };
}

test('quiet reviews parse and retire with no journal, simulation or lore mutation', () => {
    const { api, bridge, events } = setup();
    api.lore.registerCatalog('review-lore', [{ id: 'moon', key: ['moon'], sticky: 3, content: 'Moonlight' }]);
    const lore = () => api.lore.resolveActivation({ catalogId: 'review-lore', identity, turnIndex: 0, messages: ['moon'] });
    const before = lore();
    assert.deepEqual(before.entries.map(entry => entry.id), ['moon']);
    const checkpoint = api.checkpoint();
    const result = bridge.runQuietReview({
        rawReviewText: '<think>Private review notes</think>Keep this critique.<lpe_tail><lpe_receipt>delta: {"hp":0}',
    });
    assert.equal(result.visibleText, 'Keep this critique.');
    assert.deepEqual(result.reasoning, ['Private review notes']);
    assert.match(result.textHash, /fnv64:/);
    assert.equal(api.generation.stageProposal({ generationId: result.generationId, producerId: 'clerk' }).code, 'MODE_EXCLUDED');
    assert.equal(api.generation.acceptGeneration(result.generationId, { textHash: result.textHash }).code, 'MODE_EXCLUDED');
    assert.equal(api.simulationRevision(identity), 0);
    assert.equal(events.length, 1);
    assert.deepEqual(api.checkpoint(), checkpoint);
    assert.deepEqual(lore(), before);
    bridge.dispose();
});

test('Vexa migration preview is detached, performs optional schema migration and stores only ephemeral output', () => {
    const { api, bridge } = setup();
    const metadata = { vexa_state: { v: 1, snapshot: { world: { loc: 'Ford', _legacy: true } }, cardVars: { item: 1 } } };
    const original = structuredClone(metadata);
    assert.equal(bridge.previewV1Migration({ metadata }).receipt.code, 'CAPABILITY_DENIED');
    api.grant(owner, 'state.write');
    api.registerPackage({ ...manifest, id: 'migration-provider', scopes: ['swipe'] });
    api.registerSchema('migration-provider', {
        version: 2, paths: { '/migration': { scope: 'swipe', type: 'object', default: {} } },
        migrations: { 1: state => ({ ...state, upgraded: true }) },
    });
    const { preview, receipt } = bridge.previewV1Migration({ metadata, migrateOwner: 'migration-provider', fromVersion: 1 });
    assert.equal(receipt.ok, true);
    assert.equal(preview.journal.swipe.world.loc, 'Ford');
    assert.equal(preview.migrated.upgraded, true);
    assert.equal(preview.journal.swipe.upgraded, undefined);
    assert.deepEqual(JSON.parse(api.read(identity, 'ephemeral', '/studio/preview/json')), preview);
    assert.deepEqual(metadata, original);
    assert.equal(api.simulationRevision(identity), 0);
    assert.doesNotMatch(JSON.stringify(api.checkpoint()), /Ford/);
    bridge.dispose();
});

test('exports require explicit confirmation, verify digest and can be revoked', async () => {
    const { api, bridge } = setup();
    const data = { regions: [{ id: 'ridge', x: 1, y: 3 }] };
    assert.deepEqual(bridge.inspectLockfile().packages[0].grants, []);
    await assert.rejects(bridge.exportDataPackage({ manifest, data }), { code: 'CAPABILITY_DENIED' });
    assert.equal(bridge.requestGrant(owner, 'package.export', { confirmed: 'yes' }).code, 'CONFIRMATION_REQUIRED');
    assert.equal(bridge.requestGrant(owner, 'package.export', { confirmed: true }).ok, true);
    const text = await bridge.exportDataPackage({ manifest, data });
    const bundle = await api.importPackage(text);
    assert.equal(await api.packageDigest(bundle), bundle.manifest.digest);
    assert.match(bundle.manifest.digest, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(bundle.data, data);
    assert.equal(bridge.revokeGrant(owner, 'package.export'), true);
    await assert.rejects(bridge.exportDataPackage({ manifest, data }), /Confirm a package.export grant/);
    bridge.dispose();
    assert.throws(() => bridge.inspectLockfile(), /disposed/);
    assert.equal(createCreatorStudioV2Bridge({ v2Api: null }), null);
});
