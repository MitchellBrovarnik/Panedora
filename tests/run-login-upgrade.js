// Called by the login upgrade workflow in two disposable checkouts.
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const previous = path.resolve(process.argv[2]);
const current = path.resolve(__dirname, '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'panedora-upgrade-'));
const version = '2.0.2';
const mac = process.platform === 'darwin';

function prepare(source) {
    execFileSync(process.execPath, ['build.js'], { cwd: source });
    // Work on copies. Never include the test entry point in a release build.
    const dist = path.join(source, 'dist');
    const dir = path.join(root, source === current ? 'new' : 'old');
    fs.cpSync(dist, dir, { recursive: true });
    const metadata = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')));
    metadata.main = 'electron-login-upgrade.js';
    // Release builds take the version from the tag. Use a test-only next version.
    metadata.version = source === previous ? version : '2.0.3-test';
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(metadata));
    fs.copyFileSync(path.join(__dirname, metadata.main), path.join(dir, metadata.main));
    return dir;
}

async function check(packaged, oldApp, newApp) {
    const profile = fs.mkdtempSync(path.join(root, 'profile-'));
    const label = packaged ? 'Packaged Panedora' : 'Electron';
    let original, binary;
    for (const stage of ['original', 'upgrade', 'restart', 'signed-out']) {
        const target = stage === 'original' ? oldApp : newApp;
        if (packaged && (stage === 'original' || stage === 'upgrade')) {
            binary = await pack(stage === 'original' ? previous : current, target);
        }
        const exe = packaged ? binary : require('electron');
        const args = ['--user-data-dir=' + profile];
        if (!packaged) args.push(target);
        const child = spawnSync(exe, args, {
            env: { ...process.env, PANEDORA_STAGE: stage, PANEDORA_PROFILE: profile },
            encoding: 'utf8', timeout: 50000, killSignal: 'SIGKILL'
        });
        if (child.error) throw child.error;
        const file = path.join(profile, stage + '.json');
        const result = fs.existsSync(file) && JSON.parse(fs.readFileSync(file));
        if (!result || result.error || child.status !== 0) {
            console.error(child.stderr?.slice(-1500));
            throw new Error(label + ' failed during ' + stage + ' ' + JSON.stringify(result));
        }
        if (stage === 'signed-out') {
            assert.equal(result.signedOut, true);
            console.log(label, 'PASS signed out on next launch');
            continue;
        }
        assert.equal(result.packaged, packaged);
        console.log(label, stage, 'PASS sign-in and station loading', result.backend, result.electron);
        if (stage === 'original') {
            assert.equal(result.version, version);
            original = result.backend;
            // Test OS-backed storage independently of the unsigned macOS app,
            // which can legitimately have used the app's AES fallback.
            if (!mac || !packaged) assert.equal(original, 'safe');
        } else {
            if (original === 'safe') assert.equal(result.backend, 'safe');
            assert.doesNotMatch(child.stderr, /safeStorage.*is deprecated/);
        }
    }
}

async function pack(source, appDir) {
    const { build, Platform } = require('electron-builder');
    const config = require(path.join(source, 'electron-builder.config.js'));
    const project = path.join(root, 'package');
    const output = path.join(project, 'out');
    fs.rmSync(project, { recursive: true, force: true, maxRetries: 5 });
    fs.mkdirSync(project, { recursive: true });
    fs.copyFileSync(path.join(appDir, 'package.json'), path.join(project, 'package.json'));
    fs.cpSync(appDir, path.join(project, 'dist'), { recursive: true });
    await build({
        projectDir: project, targets: Platform.current().createTarget('dir'), publish: 'never',
        config: { ...config, electronVersion: require('electron/package.json').version,
            directories: { app: 'dist', output } }
    });
    // Use the same install path across versions, as an in-place update does.
    const dir = fs.readdirSync(output).find(name => mac ? /^mac(-|$)/.test(name) : name.endsWith('-unpacked'));
    return path.join(output, dir, mac ? 'Panedora.app/Contents/MacOS/Panedora' : 'Panedora.exe');
}

async function main() {
    console.log('Upgrade from v' + version, process.platform, process.arch, os.release());
    const oldApp = prepare(previous);
    const newApp = prepare(current);
    await check(false, oldApp, newApp);
    await check(true, oldApp, newApp);
}

main().catch(error => {
    console.error(error);
    process.exitCode = 1;
}).finally(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
