const owner = 'st-lpe-creator-studio';

export const CREATOR_STUDIO_MANIFEST = {
    id: owner, version: '1.0.0', digest: 'sha256:' + '0'.repeat(64), engine: '^2.0.0-beta.1',
    provides: ['authoring.creator-studio'], requires: {}, conflicts: [],
    capabilities: ['state.write', 'package.export'], scopes: ['ephemeral', 'chat'],
    schemas: [{
        version: 1,
        paths: {
            '/studio': { scope: 'chat', type: 'object' },
            '/studio/project': { scope: 'chat', type: 'object', default: {} },
            '/studio/preview': { scope: 'ephemeral', type: 'object', default: {} },
        },
    }],
    overlays: [], uiMounts: [],
};

export function createCreatorStudioV2Bridge({ v2Api, resolveIdentity } = {}) {
    if (v2Api?.version !== 2) return null;
    v2Api.registerPackage(CREATOR_STUDIO_MANIFEST);
    let disposed = false;
    function active() {
        if (disposed) throw new Error('Creator Studio v2 bridge is disposed');
    }

    return Object.freeze({
        runQuietReview({ identity = resolveIdentity?.(), rawReviewText }) {
            active();
            if (!identity) throw new Error('Open a v2 chat before reviewing a card.');
            if (typeof rawReviewText !== 'string') throw new TypeError('Expected review text');
            const { generation } = v2Api;
            const { generationId } = generation.beginGeneration({ identity, mode: 'quiet_review' });
            let output;
            try {
                output = generation.processOutput({ generationId, text: rawReviewText });
                if (!output.ok) throw new Error('Could not parse quiet review: ' + output.code);
            } catch (error) {
                generation.abortGeneration(generationId);
                throw error;
            }
            // Retire the attempt through the mode exclusion guard. This allocates
            // no journal revision and keeps late submissions fenced.
            const excluded = generation.acceptGeneration(generationId, { textHash: output.textHash });
            if (excluded.code !== 'MODE_EXCLUDED') throw new Error('Quiet review exclusion failed');
            return { ...output.envelope, generationId };
        },
        previewV1Migration({ identity = resolveIdentity?.(), metadata, messages, context, migrateOwner, fromVersion }) {
            active();
            const journal = v2Api.importV1Journal(metadata, messages, context);
            const preview = migrateOwner
                ? { journal, migrated: v2Api.migrateSchema(migrateOwner, fromVersion, structuredClone(journal.swipe)) }
                : { journal };
            // Store the detached legacy payload as JSON text. Its legacy
            // reserved keys have no meaning in the v2 state schema.
            const expectedRevision = v2Api.revision(identity);
            const receipt = v2Api.propose({ identity, owner, scope: 'ephemeral', expectedRevision,
                key: owner + ':preview:' + expectedRevision,
                commands: { op: 'set', path: '/studio/preview', value: { json: JSON.stringify(preview) } } });
            return { preview, receipt };
        },
        async exportDataPackage({ manifest, data, verify = true }) {
            active();
            let text;
            try { text = await v2Api.exportPackage(owner, { manifest, data }); }
            catch (error) {
                const grants = v2Api.lockfile().packages.find(pkg => pkg.id === owner)?.grants;
                if (!grants?.includes('package.export')) {
                    throw Object.assign(new Error('Confirm a package.export grant for Creator Studio, then retry the export.'),
                        { code: 'CAPABILITY_DENIED', cause: error });
                }
                throw error;
            }
            if (verify) {
                active();
                const bundle = JSON.parse(text);
                if (await v2Api.packageDigest(bundle) !== bundle.manifest.digest) throw new Error('Export digest mismatch');
                active();
                // Verification via the host importer also registers the package.
                await v2Api.importPackage(text);
            }
            return text;
        },
        inspectLockfile() {
            active();
            return v2Api.lockfile();
        },
        requestGrant(packageId, capability, { confirmed } = {}) {
            active();
            if (confirmed !== true) return { ok: false, code: 'CONFIRMATION_REQUIRED' };
            v2Api.grant(packageId, capability);
            return { ok: true };
        },
        revokeGrant(packageId, capability) {
            active();
            return v2Api.revoke(packageId, capability);
        },
        dispose() { disposed = true; },
    });
}
