const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '..', 'js', 'app.js'), 'utf8');
const start = app.indexOf('function getNotePhotoStorageTarget(');
const end = app.indexOf('async function carregarAlertasIncidentes()', start);
assert.ok(start >= 0 && end > start);

function setup({ confirmed = true, online = true, role = 'admin', pending = [], note = {}, storageError = null, deleteResult = true } = {}) {
    const records = [
        { id: 'note', property_id: 'property', created_by: 'cleaner', type: 'note', photos: [], ...note },
        { id: 'incident', property_id: 'property', created_by: 'cleaner', type: 'damage' }
    ];
    const cleaningTasks = [{ id: 'task', cleaner_notes: 'Keep this cleaning' }];
    const calls = [];
    const toasts = [];
    let queue = pending;
    const context = {
        URL, SUPABASE_URL: 'https://example.test', currentLang: 'en', userRole: role,
        currentUser: { id: role === 'admin' ? 'owner' : 'cleaner' },
        i18n: { en: {
            history_delete_note_confirm: 'Confirm', history_delete_note_success: 'Deleted',
            history_delete_note_error: 'Delete failed', history_delete_note_offline: 'Offline',
            history_delete_note_pending: 'Pending', history_delete_note_invalid_photo: 'Invalid photo',
            history_delete_note_photos_removed: 'Photos may be removed',
            history_delete_note_refresh_error: 'Refresh failed'
        } },
        window: { location: { href: 'https://app.test/' }, confirm: () => confirmed },
        navigator: { onLine: online },
        console: { error() {} },
        getTenantOwnerId: () => 'owner',
        listPendingOfflineItems: async () => queue,
        syncPendingData: async () => { calls.push('sync'); queue = []; },
        showToast: (...args) => toasts.push(args),
        loadGlobalIncidentHistory: async () => calls.push('history'),
        refreshUrgentIncidentBadge: async () => calls.push('badge'),
        carregarAlertasIncidentes: async () => calls.push('alerts'),
        loadPropertyIncidentHistory: async () => calls.push('property'),
        document: { querySelectorAll: () => [{}] },
        supabaseClient: {
            storage: { from: bucket => ({ remove: async paths => {
                calls.push({ bucket, paths: Array.from(paths) });
                return { error: storageError };
            } }) },
            from: table => {
                assert.equal(table, 'property_incidents');
                const filters = {};
                const query = {
                    eq(key, value) { filters[key] = value; return this; },
                    async maybeSingle() {
                        calls.push({ lookup: { ...filters } });
                        return { data: records.find(record => record.id === filters.id && record.type === filters.type) || null, error: null };
                    },
                    async select() {
                        calls.push({ delete: { ...filters } });
                        const index = records.findIndex(record => record.id === filters.id
                            && record.type === filters.type && record.property_id === filters.property_id);
                        if (!deleteResult || index < 0) return { data: [], error: null };
                        return { data: [records.splice(index, 1)[0]], error: null };
                    }
                };
                return { select: () => query, delete: () => query };
            }
        }
    };
    vm.createContext(context);
    vm.runInContext(app.slice(start, end), context);
    return { context, records, cleaningTasks, calls, toasts, setQueue: value => { queue = value; } };
}

test('history offers deletion only on notes the current user may manage', async () => {
    const list = {
        innerHTML: '',
        querySelectorAll() { return []; }
    };
    const count = {};
    const propertyFilter = { value: 'all', replaceChildren() {} };
    const elements = {
        'history-records-list': list,
        'history-results-count': count,
        'history-property-filter': propertyFilter,
        'history-date-filter': { value: '' },
        'history-sort': { value: 'desc' }
    };
    const records = [
        { id: 'own-note', property_id: 'p', created_by: 'cleaner', type: 'note', priority: 'normal', description: 'own', photos: [], properties: { name: 'Home' } },
        { id: 'other-note', property_id: 'p', created_by: 'other', type: 'note', priority: 'normal', description: 'other', photos: [], properties: { name: 'Home' } },
        { id: 'damage', property_id: 'p', created_by: 'cleaner', type: 'damage', priority: 'normal', description: 'damage', photos: [], properties: { name: 'Home' } }
    ];
    const query = {
        select() { return this; }, eq() { return this; }, order() { return this; },
        async range() { return { data: records, error: null }; }
    };
    const context = {
        currentUser: { id: 'cleaner' }, userRole: 'cleaner', currentLang: 'en',
        i18n: { en: { history_loading: 'Loading', history_all_properties: 'All', history_results_count: '{count}', history_delete_note: 'Delete note', history_normal: 'Normal' } },
        document: { getElementById: id => elements[id] }, navigator: { onLine: true },
        globalIncidentHistoryRequestId: 0, globalHistoryPreviewUrls: [], globalIncidentPriorityFilter: 'all',
        allPropertiesCache: [{ id: 'p', name: 'Home' }],
        URL, Option: function (label, value) { this.label = label; this.value = value; },
        getTenantOwnerId: () => 'owner', listPendingOfflineItems: async () => [],
        resolveIncidentPhotoRecords: async incidents => incidents,
        safeIncidentPhotoUrl: value => value,
        escapePropertyHTML: value => String(value), getIncidentTypeLabel: type => type,
        supabaseClient: { from: () => query }, console
    };
    vm.createContext(context);
    const renderStart = app.indexOf('function globalHistoryPriorityLabel(');
    vm.runInContext(app.slice(renderStart, start), context);
    await context.loadGlobalIncidentHistory();
    assert.match(list.innerHTML, /data-history-delete-note="own-note"/);
    assert.doesNotMatch(list.innerHTML, /data-history-delete-note="other-note"/);
    assert.doesNotMatch(list.innerHTML, /data-history-delete-note="damage"/);
});

test('confirmed deletion synchronizes a pending note, removes its photos and preserves cleanings', async () => {
    const photo = 'owner/property/note/photo.jpg';
    const env = setup({
        pending: [{ type: 'incident', userId: 'owner', incidentId: 'note' }],
        note: { photos: [photo], photo_url: photo }
    });
    await env.context.deleteHistoryNote('note');
    assert.equal(env.calls[0], 'sync');
    assert.deepEqual(env.calls.find(call => call.bucket).paths, [photo]);
    assert.equal(env.calls.find(call => call.delete).delete.type, 'note');
    assert.deepEqual(env.records.map(record => record.id), ['incident']);
    assert.equal(env.cleaningTasks[0].cleaner_notes, 'Keep this cleaning');
    assert.deepEqual(env.toasts[0], ['Deleted']);
    for (const refresh of ['history', 'badge', 'alerts', 'property']) assert.ok(env.calls.includes(refresh));
});

test('cancellation, offline access and failed pending synchronization do not delete records', async () => {
    const cancelled = setup({ confirmed: false });
    await cancelled.context.deleteHistoryNote('note');
    assert.equal(cancelled.calls.length, 0);
    const offline = setup({ online: false });
    await offline.context.deleteHistoryNote('note');
    assert.deepEqual(offline.toasts[0], ['Offline', 'error']);
    const pending = setup({ pending: [{ type: 'incident', userId: 'owner', incidentId: 'note' }] });
    pending.context.syncPendingData = async () => false;
    await pending.context.deleteHistoryNote('note');
    assert.equal(pending.records.length, 2);
    assert.match(pending.toasts[0][0], /Pending/);
});

test('only authorized notes are deleted and storage or database failures are reported', async () => {
    const notNote = setup();
    await notNote.context.deleteHistoryNote('incident');
    assert.equal(notNote.records.length, 2);
    assert.equal(notNote.toasts[0][1], 'error');
    const otherAuthor = setup({ role: 'cleaner', note: { created_by: 'someone-else' } });
    await otherAuthor.context.deleteHistoryNote('note');
    assert.equal(otherAuthor.records.length, 2);
    const unsafePhoto = setup({ note: { photos: ['owner/property/another-task/photo.jpg'] } });
    await unsafePhoto.context.deleteHistoryNote('note');
    assert.equal(unsafePhoto.calls.some(call => call.bucket), false);
    assert.equal(unsafePhoto.records.length, 2);
    const storage = setup({ note: { photos: ['owner/property/note/photo.jpg'] }, storageError: new Error('denied') });
    await storage.context.deleteHistoryNote('note');
    assert.equal(storage.records.length, 2);
    assert.match(storage.toasts[0][0], /Photos may be removed/);
    const noRow = setup({ deleteResult: false });
    await noRow.context.deleteHistoryNote('note');
    assert.equal(noRow.records.length, 2);
    assert.equal(noRow.toasts[0][1], 'error');
});
