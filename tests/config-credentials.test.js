const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { loadModule } = require('./test-helpers');

const email = 'listener@example.invalid';
const password = 'fixture 音楽 🎧';
const original = Buffer.from([118, 49, 48, 0, 255, 194, 128]);
const legacy = { email, passwordEncrypted: 'safe:' + original.toString('base64') };

function profile(t, credentials, safeStorage) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-credentials-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'panedora-config.json');
    fs.writeFileSync(file, JSON.stringify({ credentials, volume: 37 }));
    const electron = { app: { getPath: () => dir }, safeStorage };
    return {
        open: () => loadModule(path.join(__dirname, '..', 'config.js'), { electron }),
        saved: () => JSON.parse(fs.readFileSync(file, 'utf8')).credentials
    };
}

test('existing safeStorage bytes unlock before any rewrite and new bytes survive a restart', async t => {
    const rotated = Buffer.from([118, 49, 49, 0, 252, 240]);
    const storage = {
        isAsyncEncryptionAvailable: async () => true,
        decryptStringAsync: async bytes => {
            assert.deepEqual(bytes, original);
            return { result: password, shouldReEncrypt: true };
        },
        encryptStringAsync: async value => {
            assert.equal(value, password);
            return rotated;
        }
    };
    const { open, saved } = profile(t, legacy, storage);
    const config = open();
    assert.deepEqual({ ...await config.getCredentials() }, { email, password });
    assert.deepEqual(saved(), legacy);
    await config.setCredentials(email, password);
    assert.deepEqual(saved(), { email, passwordEncrypted: 'safe:' + rotated.toString('base64') });
    storage.decryptStringAsync = async bytes => {
        assert.deepEqual(bytes, rotated);
        return { result: password, shouldReEncrypt: false };
    };
    assert.deepEqual({ ...await open().getCredentials() }, { email, password });
});

test('a temporary keychain failure preserves the original login for retry', async t => {
    const unavailable = async () => { throw new Error('locked'); };
    const storage = {
        isAsyncEncryptionAvailable: async () => true,
        decryptStringAsync: unavailable,
        encryptStringAsync: unavailable
    };
    const { open, saved } = profile(t, legacy, storage);
    assert.equal(await open().getCredentials(), null);
    assert.deepEqual(saved(), legacy);
    await open().setCredentials(email, password);
    assert.deepEqual(saved(), legacy);
    storage.decryptStringAsync = async () => ({ result: password });
    assert.equal((await open().getCredentials()).password, password);
});

test('Linux basic storage keeps the app fallback, and old AES records still unlock with a keychain', async t => {
    const storage = {
        isAsyncEncryptionAvailable: async () => true,
        getSelectedStorageBackend: () => 'basic_text',
        encryptStringAsync: async () => Buffer.from('fixture')
    };
    const { open, saved } = profile(t, null, storage);
    await open().setCredentials(email, password);
    assert.match(saved().passwordEncrypted, /^aes:/);
    storage.getSelectedStorageBackend = () => 'gnome_libsecret';
    assert.deepEqual({ ...await open().getCredentials() }, { email, password });
});

test('both legacy password fields upgrade without losing the saved login', async t => {
    for (const field of ['password', 'passwordEncrypted']) {
        const { open, saved } = profile(t, { email, [field]: password }, {
            isAsyncEncryptionAvailable: async () => false
        });
        const config = open();
        const creds = await config.getCredentials();
        assert.deepEqual({ ...creds }, { email, password });
        await config.setCredentials(creds.email, creds.password);
        assert.match(saved().passwordEncrypted, /^aes:/);
        assert.equal(saved().password, undefined);
        assert.equal((await open().getCredentials()).password, password);
    }
});

test('late reads, migrations and saves cannot restore a cleared account', async t => {
    for (const action of ['read', 'migrate', 'save']) {
        const ready = Promise.withResolvers();
        const { open, saved } = profile(t, action === 'migrate' ? { email, password } : legacy, {
            isAsyncEncryptionAvailable: async () => true,
            encryptStringAsync: async () => { await ready.promise; return original; },
            decryptStringAsync: async () => { await ready.promise; return { result: password }; }
        });
        const config = open();
        const pending = action === 'save' ? config.setCredentials(email, password) : config.getCredentials();
        if (action === 'read') config.clearCredentials();
        else config.clearAll();
        ready.resolve();
        assert.equal(await pending, action === 'save' ? undefined : null);
        assert.equal(saved(), null);
    }
});

test('a reload during a save waits for the new account', async t => {
    const ready = Promise.withResolvers();
    const { open } = profile(t, legacy, {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: () => ready.promise,
        decryptStringAsync: async bytes => ({ result: bytes.equals(original) ? 'old' : 'new' })
    });
    const config = open();
    const saving = config.setCredentials('new@example.invalid', 'new');
    const reading = config.getCredentials();
    ready.resolve(Buffer.from('updated'));
    await saving;
    assert.deepEqual({ ...await reading }, { email: 'new@example.invalid', password: 'new' });
});

test('only the newest valid save can change the account, preserving settings edited meanwhile', async t => {
    const slow = Promise.withResolvers();
    const { open, saved } = profile(t, null, {
        isAsyncEncryptionAvailable: async () => true,
        encryptStringAsync: async value => value === password ? slow.promise : original
    });
    const config = open();
    const first = config.setCredentials('first@example.invalid', password);
    config.setVolume(47);
    await config.setCredentials(email, 'second');
    slow.resolve(Buffer.from('stale'));
    await first;
    await config.setCredentials('cancelled@example.invalid', 'third', () => false);
    assert.deepEqual(saved(), legacy);
    assert.equal(open().getVolumeSettings().volume, 47);
});
