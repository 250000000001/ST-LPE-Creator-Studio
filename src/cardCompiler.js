import { CARD_OPTIONS, getActiveSelections, normalizeDraft } from './cardMaking.js';
import { fnv1a32, stableStringify, toInertText } from './authoringTools.js';

export const COMPILER_VERSION = 1;
export const EXT_KEY = 'lpe_creator_studio';
export const PROJECT_FORMAT = 'lpe-creator-studio.project';
export const PACKAGE_FORMAT = 'lpe-creator-studio.package';
export const MAX_PNG_BYTES = 20 * 1024 * 1024;

const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const RESERVED_TAGS = /<(\/?)\s*(UpdateVariable|JSONPatch|Analysis|lpe_choices|choice|StatusPlaceHolder(?:Impl)?|status_current_variable|InitVar)/gi;

/* ───────────────────────── input escaping ───────────────────────── */

/** Inert text for card fields: no control/bidi chars, and contract tags in user text can never be live. */
export function escapeCardText(value, maxLength = 4000) {
    return toInertText(value, maxLength).replace(RESERVED_TAGS, '&lt;$1$2');
}

function escapeLine(value, maxLength = 400) {
    return escapeCardText(value, maxLength).replace(/\s*\n\s*/g, ' ').trim();
}

/* ───────────────────────── notes parsing ───────────────────────── */

const DIRECTIVE = /^\s*(opening|role|scenario|choice|lore|var)\s*:\s*(.*)$/i;

/**
 * Custom notes may carry directives, one per line:
 * `Opening:`, `Role:`, `Scenario:`, `Choice:` (repeatable), `Lore: key1, key2 = text` (repeatable),
 * `Var: path = value` (repeatable). Everything else is free premise text.
 */
export function parseNotes(notes) {
    const out = { opening: '', role: '', scenario: '', choices: [], lore: [], vars: [], free: [] };
    for (const raw of String(notes ?? '').split(/\r\n?|\n/)) {
        const match = raw.match(DIRECTIVE);
        if (!match) { if (raw.trim()) out.free.push(raw.trim()); continue; }
        const kind = match[1].toLowerCase();
        const body = match[2].trim();
        if (!body) continue;
        if (kind === 'choice') out.choices.push(body);
        else if (kind === 'lore') out.lore.push(body);
        else if (kind === 'var') out.vars.push(body);
        else out[kind] = out[kind] ? `${out[kind]}\n${body}` : body;
    }
    return out;
}

function parseVarLine(line) {
    const eq = line.indexOf('=');
    if (eq < 1) return null;
    const path = line.slice(0, eq).trim();
    if (!/^[A-Za-z_]\w*(\.[A-Za-z_]\w*)*$/.test(path)) return null;
    const segments = path.split('.');
    if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) return null;
    const rawValue = line.slice(eq + 1).trim();
    let value;
    try { value = JSON.parse(rawValue); } catch { value = rawValue; }
    return { segments, value: sanitizeValue(value, 0) };
}

function sanitizeValue(value, depth) {
    if (typeof value === 'string') return escapeLine(value, 200);
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value === 'boolean') return value;
    if (Array.isArray(value) && depth < 3) return value.slice(0, 50).map((item) => sanitizeValue(item, depth + 1));
    return '';
}

function setPath(root, segments, value) {
    let node = root;
    for (const segment of segments.slice(0, -1)) {
        if (!node[segment] || typeof node[segment] !== 'object' || Array.isArray(node[segment])) node[segment] = {};
        node = node[segment];
    }
    node[segments.at(-1)] = value;
}

/* ───────────────────────── MVU contract ───────────────────────── */

function leafTypes(node, prefix = '', out = {}) {
    for (const [key, value] of Object.entries(node)) {
        const path = `${prefix}/${key}`;
        if (value && typeof value === 'object' && !Array.isArray(value)) leafTypes(value, path, out);
        else out[path] = Array.isArray(value) ? 'array' : typeof value;
    }
    return out;
}

function buildInitState(vars) {
    const stat = { location: 'Unknown', time: 'Day 1, Morning', health: 100, inventory: [] };
    for (const line of vars) {
        const parsed = parseVarLine(line);
        if (parsed) setPath(stat, parsed.segments, parsed.value);
    }
    return stat;
}

function buildContract(initVar) {
    return {
        version: 1,
        root: 'stat_data',
        initEntry: '[InitVar]',
        updateTag: 'UpdateVariable',
        patchTag: 'JSONPatch',
        ops: ['replace', 'delta', 'add', 'remove'],
        variables: leafTypes(initVar),
    };
}

function mvuRulesText(contract) {
    const vars = Object.entries(contract.variables).map(([path, type]) => `${path} (${type})`).join(', ');
    return [
        'Variable update contract (MVU). Game state lives in stat_data and starts from the [InitVar] entry.',
        `Tracked variables as JSON pointers: ${vars}.`,
        'After every reply, append exactly one block:',
        '<UpdateVariable>',
        '<Analysis>One short line on what changed and why.</Analysis>',
        '<JSONPatch>[{"op":"replace","path":"/location","value":"New place"},{"op":"delta","path":"/health","value":-5},{"op":"add","path":"/inventory/-","value":"item"}]</JSONPatch>',
        '</UpdateVariable>',
        'Allowed ops: replace (same type), delta (numbers only), add (append to arrays with /-), remove (array index). Use [] when nothing changed. Never invent variables or touch paths outside the list.',
    ].join('\n');
}

/**
 * Apply an assistant reply's <UpdateVariable> patch to MVU state, enforcing the contract.
 * Pure: returns { state, applied, rejected, analysis }.
 */
export function applyMvuUpdate(contract, state, replyText) {
    const next = structuredClone(state);
    const result = { state: next, applied: [], rejected: [], analysis: '' };
    const block = String(replyText ?? '').match(/<UpdateVariable>([\s\S]*?)<\/UpdateVariable>/i);
    if (!block) { result.rejected.push({ reason: 'no UpdateVariable block' }); return result; }
    result.analysis = (block[1].match(/<Analysis>([\s\S]*?)<\/Analysis>/i)?.[1] ?? '').trim();
    const raw = block[1].match(/<JSONPatch>([\s\S]*?)<\/JSONPatch>/i)?.[1];
    let ops;
    try { ops = JSON.parse(raw); } catch { ops = null; }
    if (!Array.isArray(ops)) { result.rejected.push({ reason: 'invalid JSONPatch' }); return result; }
    for (const op of ops) {
        const reason = applyOp(contract, next, op);
        if (reason) result.rejected.push({ op, reason });
        else result.applied.push(op);
    }
    return result;
}

function resolve(state, segments) {
    let node = state;
    for (const segment of segments) {
        if (FORBIDDEN_SEGMENTS.has(segment) || !node || typeof node !== 'object' || !Object.hasOwn(node, segment)) return null;
        node = node[segment];
    }
    return node;
}

function applyOp(contract, state, op) {
    if (!op || typeof op !== 'object' || typeof op.path !== 'string' || !contract.ops.includes(op.op)) return 'invalid operation';
    const segments = op.path.split('/').slice(1);
    if (!op.path.startsWith('/') || !segments.length) return 'invalid path';
    const last = segments.at(-1);
    const isElement = op.op === 'add' ? last === '-' : op.op === 'remove' && /^\d+$/.test(last);
    const leafPath = isElement ? `/${segments.slice(0, -1).join('/')}` : op.path;
    const type = contract.variables[leafPath];
    if (!type) return 'unknown variable';
    const parent = resolve(state, segments.slice(0, -1));
    if (!parent || typeof parent !== 'object') return 'unknown variable';
    const key = isElement ? null : last;
    if (op.op === 'replace') {
        const valid = type === 'array' ? Array.isArray(op.value) : (typeof op.value === type && op.value !== null);
        if (!valid) return 'type mismatch';
        parent[key] = typeof op.value === 'string' ? escapeLine(op.value, 200) : (Array.isArray(op.value) ? sanitizeValue(op.value, 0) : op.value);
    } else if (op.op === 'delta') {
        if (type !== 'number' || typeof op.value !== 'number' || !Number.isFinite(op.value)) return 'type mismatch';
        parent[key] += op.value;
    } else if (op.op === 'add') {
        if (type !== 'array') return 'type mismatch';
        const arr = resolve(state, segments.slice(0, -1));
        if (!Array.isArray(arr) || ['object', 'function'].includes(typeof op.value) || op.value === undefined) return 'type mismatch';
        arr.push(typeof op.value === 'string' ? escapeLine(op.value, 200) : op.value);
    } else {
        const arr = resolve(state, segments.slice(0, -1));
        const index = Number(last);
        if (type !== 'array' || !Array.isArray(arr) || index >= arr.length) return 'unknown variable';
        arr.splice(index, 1);
    }
    return null;
}

/** Read native LPE choices or older lettered choices. */
export function extractChoices(text) {
    const block = String(text ?? '').match(/<lpe_choices>([\s\S]*?)<\/lpe_choices>/i);
    if (block) return [...block[1].matchAll(/<choice>(.*?)<\/choice>/gi)].map((m, i) => ({ id: String.fromCharCode(65 + i), text: m[1] }));
    const body = String(text ?? '').match(/<choices>([\s\S]*?)<\/choices>/i)?.[1] ?? '';
    return body.split('\n').map((line) => line.match(/^\s*([A-F])[.)]\s+(.+?)\s*$/)).filter(Boolean).map((m) => ({ id: m[1], text: m[2] }));
}

/* ───────────────────────── lorebook ───────────────────────── */

function cleanKeys(keys) {
    return [...new Set(keys.map((key) => escapeLine(key, 64).toLowerCase()).filter(Boolean))].slice(0, 12);
}

function loreEntry(id, name, keys, content, extra = {}) {
    return {
        id,
        name,
        comment: name,
        keys,
        secondary_keys: [],
        content,
        enabled: true,
        insertion_order: 100 + id,
        case_sensitive: false,
        priority: 10,
        selective: false,
        constant: false,
        position: 'after_char',
        extensions: {},
        ...extra,
    };
}

/* ───────────────────────── compiler ───────────────────────── */

const DEFAULT_CHOICES = ['Take a careful look around.', 'Speak to {{char}}.', 'Move on and see what happens.'];

/** Compile a draft into a playable card model plus V2/V3 card objects. Deterministic for a given `now`. */
export function compileCard(draftInput, { now = new Date().toISOString() } = {}) {
    const draft = normalizeDraft(draftInput);
    draft.title = toInertText(draft.title, 500);
    draft.customNotes = toInertText(draft.customNotes, 50000);
    const active = getActiveSelections(draft);
    if (!active.length) throw new Error('Select at least one card component before compiling.');
    const on = new Set(active.map((option) => option.id));
    const notes = parseNotes(draft.customNotes);
    const name = escapeLine(draft.title || 'Untitled Card', 120);
    const premise = escapeCardText(notes.free.join('\n'), 2000);

    const description = on.has('characters')
        ? escapeCardText(notes.role || `{{char}} is the central figure of ${name}. ${premise}`.trim(), 2000)
        : '';
    const scenario = on.has('worldPremise')
        ? escapeCardText(notes.scenario || premise || `A story set in the world of ${name}.`, 2000)
        : escapeCardText(notes.scenario, 2000);

    const trackerOn = on.has('statusTracker') || notes.vars.length > 0;
    const initVar = trackerOn ? buildInitState(notes.vars) : null;
    const contract = initVar ? buildContract(initVar) : null;

    const choices = on.has('gameUi')
        ? (notes.choices.length ? notes.choices : DEFAULT_CHOICES).slice(0, 3).map((text) => escapeLine(text, 160))
        : [];

    let firstMes = '';
    if (on.has('openingScene')) {
        const opening = escapeCardText(
            notes.opening || `${name} begins. ${premise || 'The air is still, and something is about to change.'} {{user}}, what do you do?`,
            3000,
        );
        const parts = [opening];
        if (contract) parts.push('<StatusPlaceHolderImpl/>');
        if (choices.length) parts.push('<lpe_choices>\n' + choices.map(text => '<choice>' + text + '</choice>').join('\n') + '\n</lpe_choices>');
        firstMes = parts.join('\n\n');
    }

    const entries = [];
    const nextId = () => entries.length;
    if (contract) {
        entries.push(loreEntry(nextId(), '[InitVar]', ['initvar'], JSON.stringify({ stat_data: initVar }, null, 2), { enabled: false, comment: '[InitVar]' }));
        entries.push(loreEntry(nextId(), '[mvu_update]', [], mvuRulesText(contract), { constant: true, priority: 100 }));
    }
    if (on.has('worldPremise') && (notes.scenario || premise)) {
        entries.push(loreEntry(nextId(), 'World premise', cleanKeys([name, 'world', 'setting']), escapeCardText(notes.scenario || premise, 1500)));
    }
    if (on.has('rulesMechanics')) {
        entries.push(loreEntry(nextId(), 'Rules & mechanics', cleanKeys(['rules', 'mechanics', 'dice', 'roll']),
            'Resolve risky actions fairly and consistently; consequences must follow from the established rules and current state.'));
    }
    for (const line of notes.lore.slice(0, 50)) {
        const eq = line.indexOf('=');
        if (eq < 1) continue;
        const keys = cleanKeys(line.slice(0, eq).split(','));
        const content = escapeCardText(line.slice(eq + 1).trim(), 1500);
        if (keys.length && content) entries.push(loreEntry(nextId(), keys[0], keys, content));
    }

    const rules = [
        `You are running the interactive story "${name}". Stay in role as {{char}}; never speak or act for {{user}}.`,
        on.has('rulesMechanics') ? 'Apply the rules lore entries when actions are risky or uncertain.' : '',
    ].filter(Boolean).join(' ');
    const reminders = [
        contract ? 'End every reply with an <UpdateVariable> block following the [mvu_update] contract.' : '',
        choices.length ? 'Finish each reply with a <lpe_choices> block containing 2-3 <choice>action</choice> elements.' : '',
    ].filter(Boolean).join(' ');

    const model = {
        name,
        description,
        personality: '',
        scenario,
        first_mes: firstMes,
        mes_example: '',
        system_prompt: rules,
        post_history_instructions: reminders,
        creator_notes: `Compiled by LPE Creator Studio. Sections: ${active.map((o) => o.label).join(', ')}.`,
        tags: ['lpe-creator-studio', 'interactive'],
        creator: 'LPE Creator Studio',
        character_version: '1.0',
        alternate_greetings: [],
        extensions: {
            talkativeness: '0.5',
            fav: false,
            world: '',
            depth_prompt: { prompt: '', depth: 4, role: 'system' },
            [EXT_KEY]: {
                compilerVersion: COMPILER_VERSION,
                draft: { title: draft.title, selections: { ...draft.selections }, customNotes: draft.customNotes },
                mvu: contract,
                choices: choices.length ? { tag: 'lpe_choices', labels: choices.map((_, i) => String.fromCharCode(65 + i)) } : null,
            },
        },
        character_book: {
            name: `${name} Lore`,
            description: '',
            scan_depth: 4,
            token_budget: 1024,
            recursive_scanning: false,
            extensions: {},
            entries,
        },
    };
    const seconds = Math.floor(Date.parse(now) / 1000) || 0;
    const v2 = { spec: 'chara_card_v2', spec_version: '2.0', data: structuredClone(model) };
    const v3 = {
        spec: 'chara_card_v3',
        spec_version: '3.0',
        data: { ...structuredClone(model), group_only_greetings: [], nickname: name, creation_date: seconds, modification_date: seconds },
    };
    return { draft: { title: draft.title, selections: { ...draft.selections }, customNotes: draft.customNotes }, model, v2, v3, contract, initVar };
}

/** Structural playability check of a compiled (or re-imported) card. */
export function verifyPlayableCard(card) {
    const data = card?.data ?? {};
    const issues = [];
    const need = (condition, code, message) => { if (!condition) issues.push({ code, message }); };
    need(typeof data.name === 'string' && data.name, 'NO_NAME', 'Card has no name.');
    const ext = data.extensions?.[EXT_KEY];
    const draft = ext?.draft ? normalizeDraft(ext.draft) : null;
    const on = new Set(draft ? getActiveSelections(draft).map((o) => o.id) : CARD_OPTIONS.map((o) => o.id));
    if (on.has('openingScene')) need(data.first_mes?.trim(), 'NO_OPENING', 'Opening message is empty.');
    if (on.has('characters')) need(data.description?.trim(), 'NO_ROLE', 'Role description is empty.');
    const entries = data.character_book?.entries ?? [];
    for (const entry of entries) {
        need(entry.constant || entry.keys?.length, 'UNKEYED_LORE', `Lore entry "${entry.name}" has no keys.`);
        if (entry.comment === '[InitVar]') need(entry.enabled === false, 'INITVAR_ENABLED', 'InitVar must be a disabled entry.');
    }
    if (ext?.mvu) {
        const initEntry = entries.find((entry) => entry.comment === ext.mvu.initEntry);
        let parsed = null;
        try { parsed = JSON.parse(initEntry?.content ?? ''); } catch { /* reported below */ }
        need(parsed?.stat_data, 'NO_INITVAR', 'Embedded InitVar is missing or invalid.');
        if (parsed?.stat_data) {
            need(stableStringify(leafTypes(parsed.stat_data)) === stableStringify(ext.mvu.variables), 'CONTRACT_MISMATCH', 'MVU contract does not match InitVar.');
        }
        need(entries.some((entry) => entry.constant && entry.content.includes('<UpdateVariable>')), 'NO_MVU_RULES', 'MVU update rules entry is missing.');
        need(data.first_mes?.includes('<StatusPlaceHolderImpl/>') || !on.has('openingScene'), 'NO_STATUS_PLACEHOLDER', 'Opening lacks the status placeholder.');
    }
    if (ext?.choices && on.has('openingScene')) need(extractChoices(data.first_mes).length >= 2, 'NO_CHOICES', 'Opening has fewer than two choices.');
    return { ok: issues.length === 0, issues };
}

/* ───────────────────────── bytes, base64, CRC ───────────────────────── */

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

export function crc32(bytes, seed = 0) {
    let crc = ~seed >>> 0;
    for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return ~crc >>> 0;
}

function adler32(bytes) {
    let a = 1;
    let b = 0;
    for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
    return ((b << 16) | a) >>> 0;
}

export function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

export function base64ToUtf8(b64) {
    return new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(b64));
}

export function bytesToBase64(bytes) {
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

export function base64ToBytes(b64) {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length % 4) throw new Error('Invalid base64 data.');
    return Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
}

function u32(value) {
    return Uint8Array.of(value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255);
}

function readU32(bytes, offset) {
    return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

function concat(parts) {
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of parts) { out.set(part, offset); offset += part.length; }
    return out;
}

/* ───────────────────────── PNG ───────────────────────── */

export function makeChunk(type, data) {
    const typeBytes = Uint8Array.from(type, (ch) => ch.charCodeAt(0));
    const body = concat([typeBytes, data]);
    return concat([u32(data.length), body, u32(crc32(body))]);
}

/** Parse PNG chunks, validating signature, bounds, IHDR/IEND placement, and every CRC. */
export function readPngChunks(bytes) {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('PNG data must be a Uint8Array.');
    if (bytes.length > MAX_PNG_BYTES) throw new Error('PNG is too large.');
    if (bytes.length < 8 || PNG_SIGNATURE.some((value, index) => bytes[index] !== value)) throw new Error('Not a PNG file.');
    const chunks = [];
    let offset = 8;
    while (offset < bytes.length) {
        if (offset + 12 > bytes.length) throw new Error('Truncated PNG chunk.');
        const length = readU32(bytes, offset);
        const end = offset + 12 + length;
        if (length > 0x7fffffff || end > bytes.length) throw new Error('Truncated PNG chunk.');
        const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
        if (!/^[A-Za-z]{4}$/.test(type)) throw new Error('Invalid PNG chunk type.');
        if (crc32(bytes.subarray(offset + 4, end - 4)) !== readU32(bytes, end - 4)) throw new Error(`PNG CRC mismatch in ${type} chunk.`);
        chunks.push({ type, data: bytes.subarray(offset + 8, end - 4) });
        offset = end;
        if (type === 'IEND') break;
    }
    if (chunks[0]?.type !== 'IHDR') throw new Error('PNG must begin with IHDR.');
    if (chunks.at(-1)?.type !== 'IEND' || offset !== bytes.length) throw new Error('PNG must end with IEND.');
    return chunks;
}

function textKeyword(chunk) {
    if (!['tEXt', 'iTXt', 'zTXt'].includes(chunk.type)) return null;
    const nul = chunk.data.indexOf(0);
    return nul < 0 ? null : String.fromCharCode(...chunk.data.subarray(0, nul));
}

function textChunk(keyword, text) {
    return makeChunk('tEXt', concat([Uint8Array.from(keyword, (ch) => ch.charCodeAt(0)), Uint8Array.of(0), Uint8Array.from(text, (ch) => ch.charCodeAt(0))]));
}

/** Deterministic, asset-free default preview image (96x144 RGB, stored-deflate). */
export function createDefaultPreviewPng(title = '') {
    const width = 96;
    const height = 144;
    const seed = parseInt(fnv1a32(String(title)), 16);
    const hue = (n) => 40 + ((seed >>> n) & 0x7f);
    const top = [hue(0), hue(8), 110 + ((seed >>> 16) & 0x6f)];
    const bottom = [hue(24) / 2, hue(4) / 2, 70];
    const raw = new Uint8Array((width * 3 + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const row = y * (width * 3 + 1);
        const t = y / (height - 1);
        for (let x = 0; x < width; x += 1) {
            const border = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
            const diamond = Math.abs(x - width / 2 + 0.5) + Math.abs(y - height / 2 + 0.5) < 22;
            for (let c = 0; c < 3; c += 1) {
                let value = Math.round(top[c] + (bottom[c] - top[c]) * t);
                if (diamond) value = 255 - value / 3;
                if (border) value = 235;
                raw[row + 1 + x * 3 + c] = value;
            }
        }
    }
    const blocks = [Uint8Array.of(0x78, 0x01)];
    for (let i = 0; i < raw.length; i += 65535) {
        const part = raw.subarray(i, i + 65535);
        const final = i + 65535 >= raw.length ? 1 : 0;
        blocks.push(Uint8Array.of(final, part.length & 255, part.length >>> 8, ~part.length & 255, (~part.length >>> 8) & 255), part);
    }
    blocks.push(u32(adler32(raw)));
    const ihdr = concat([u32(width), u32(height), Uint8Array.of(8, 2, 0, 0, 0)]);
    return concat([PNG_SIGNATURE, makeChunk('IHDR', ihdr), makeChunk('IDAT', concat(blocks)), makeChunk('IEND', new Uint8Array())]);
}

/**
 * Embed card metadata into a PNG. `ccv3` carries V3, `chara` carries V2 (for older readers).
 * Existing chara/ccv3 chunks are replaced; every other chunk of a provided PNG is preserved byte-for-byte.
 */
export function embedCardInPng(pngBytes, { v2, v3 }) {
    const chunks = readPngChunks(pngBytes).filter((chunk) => !['chara', 'ccv3'].includes(textKeyword(chunk)));
    const iend = chunks.pop();
    const out = [PNG_SIGNATURE, ...chunks.map((c) => makeChunk(c.type, c.data)),
        textChunk('chara', utf8ToBase64(JSON.stringify(v2))),
        textChunk('ccv3', utf8ToBase64(JSON.stringify(v3))),
        makeChunk(iend.type, iend.data)];
    return concat(out);
}

/** Read a card back out of a PNG (prefers ccv3). CRCs are verified. */
export function extractCardFromPng(pngBytes) {
    const chunks = readPngChunks(pngBytes);
    for (const keyword of ['ccv3', 'chara']) {
        const chunk = chunks.find((c) => c.type === 'tEXt' && textKeyword(c) === keyword);
        if (!chunk) continue;
        const payload = new TextDecoder('latin1').decode(chunk.data.subarray(keyword.length + 1));
        let card;
        try { card = JSON.parse(base64ToUtf8(payload)); } catch { throw new Error(`PNG ${keyword} metadata is not valid card JSON.`); }
        if (!card?.data || !String(card.spec).startsWith('chara_card_')) throw new Error('PNG metadata is not a character card.');
        return { source: keyword, card };
    }
    throw new Error('PNG contains no character card metadata.');
}

/* ───────────────────────── exports ───────────────────────── */

export function safeFileName(title, extension) {
    const base = String(title || 'card').normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu, '_').replace(/^[._]+|[._]+$/g, '').slice(0, 60) || 'card';
    return `${base}.${extension}`;
}

export function exportV2Json(draft, options) {
    const compiled = compileCard(draft, options);
    return { text: JSON.stringify(compiled.v2, null, 2), filename: safeFileName(compiled.model.name, 'v2.json'), compiled };
}

export function exportV3Json(draft, options) {
    const compiled = compileCard(draft, options);
    return { text: JSON.stringify(compiled.v3, null, 2), filename: safeFileName(compiled.model.name, 'v3.json'), compiled };
}

/** V3 PNG: uses `previewPng` (Uint8Array) when given, else the built-in default preview. */
export function exportV3Png(draft, { previewPng, ...options } = {}) {
    const compiled = compileCard(draft, options);
    const base = previewPng ?? createDefaultPreviewPng(compiled.model.name);
    return { bytes: embedCardInPng(base, compiled), filename: safeFileName(compiled.model.name, 'png'), compiled };
}

export function exportProject(draft, { exportedAt = new Date().toISOString() } = {}) {
    const normalized = normalizeDraft(draft);
    const body = { title: normalized.title, selections: normalized.selections, customNotes: normalized.customNotes };
    return stableStringify({
        format: PROJECT_FORMAT,
        formatVersion: 1,
        exportedAt,
        draft: body,
        checksum: `fnv1a32:${fnv1a32(stableStringify(body))}`,
    }, 2);
}

/** Parse an editable project; returns the normalized draft. Throws on tampering. */
export function parseProject(text) {
    let bundle;
    try { bundle = JSON.parse(String(text)); } catch { throw new Error('Project is not valid JSON.'); }
    if (bundle?.format !== PROJECT_FORMAT || bundle.formatVersion !== 1) throw new Error('Unsupported project format.');
    if (!bundle.draft || typeof bundle.draft !== 'object') throw new Error('Project is missing its draft.');
    const draft = normalizeDraft(bundle.draft);
    const body = { title: draft.title, selections: draft.selections, customNotes: draft.customNotes };
    if (bundle.checksum !== `fnv1a32:${fnv1a32(stableStringify(body))}`) throw new Error('Project checksum mismatch.');
    return draft;
}

/** Recover the editable draft from an imported card (JSON object or PNG bytes) made by this compiler. */
export function projectDraftFromCard(card) {
    const draft = card?.data?.extensions?.[EXT_KEY]?.draft;
    if (!draft) throw new Error('Card was not made by Creator Studio; no editable project embedded.');
    return normalizeDraft(draft);
}

/** Native package: one JSON file bundling project, V2, V3, and the PNG, each with a checksum. */
export function exportPackage(draft, { previewPng, exportedAt = new Date().toISOString(), now = exportedAt } = {}) {
    const compiled = compileCard(draft, { now });
    const png = embedCardInPng(previewPng ?? createDefaultPreviewPng(compiled.model.name), compiled);
    const files = {
        'project.json': exportProject(draft, { exportedAt }),
        'card.v2.json': JSON.stringify(compiled.v2, null, 2),
        'card.v3.json': JSON.stringify(compiled.v3, null, 2),
        'card.png': bytesToBase64(png),
    };
    return stableStringify({
        format: PACKAGE_FORMAT,
        formatVersion: 1,
        exportedAt,
        name: compiled.model.name,
        files,
        checksums: Object.fromEntries(Object.entries(files).map(([file, content]) => [file, `fnv1a32:${fnv1a32(content)}`])),
    }, 2);
}

/** Verify a package and return { draft, v2, v3, png, name }. */
export function parsePackage(text) {
    let bundle;
    try { bundle = JSON.parse(String(text)); } catch { throw new Error('Package is not valid JSON.'); }
    if (bundle?.format !== PACKAGE_FORMAT || bundle.formatVersion !== 1) throw new Error('Unsupported package format.');
    for (const file of ['project.json', 'card.v2.json', 'card.v3.json', 'card.png']) {
        if (typeof bundle.files?.[file] !== 'string') throw new Error(`Package is missing ${file}.`);
        if (bundle.checksums?.[file] !== `fnv1a32:${fnv1a32(bundle.files[file])}`) throw new Error(`Package checksum mismatch: ${file}.`);
    }
    return {
        name: bundle.name,
        draft: parseProject(bundle.files['project.json']),
        v2: JSON.parse(bundle.files['card.v2.json']),
        v3: JSON.parse(bundle.files['card.v3.json']),
        png: base64ToBytes(bundle.files['card.png']),
    };
}
