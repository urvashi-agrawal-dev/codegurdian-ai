#!/usr/bin/env node
/**
 * Builds an installable .vsix.
 *
 * `vsce package` cannot run directly inside the npm workspace (dependencies are
 * hoisted to the repository root), so this script copies the built extension to a
 * temporary folder, installs only its production dependencies there, packages it,
 * and copies the .vsix back into extension/.
 */
const { execSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const extensionDir = path.resolve(__dirname, '..');
const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'codeguardian-vsix-'));
const run = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit' });

if (!fs.existsSync(path.join(extensionDir, 'out', 'extension.js'))) {
    console.error('Build first: npm run build (from the repository root)');
    process.exit(1);
}

for (const item of ['out', 'media', 'LICENSE', 'README.md', '.vscodeignore']) {
    const from = path.join(extensionDir, item);
    if (fs.existsSync(from)) {
        fs.cpSync(from, path.join(staging, item), { recursive: true });
    }
}
if (!fs.existsSync(path.join(staging, 'README.md'))) {
    fs.copyFileSync(path.join(extensionDir, '..', 'README.md'), path.join(staging, 'README.md'));
}
fs.rmSync(path.join(staging, 'out', 'test'), { recursive: true, force: true });

const pkg = JSON.parse(fs.readFileSync(path.join(extensionDir, 'package.json'), 'utf8'));
// @codeguardian/shared only provides TypeScript types; nothing is required from it at runtime.
delete pkg.dependencies['@codeguardian/shared'];
delete pkg.scripts['vscode:prepublish'];
// Only production dependencies are installed in the staging folder.
delete pkg.devDependencies;
fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify(pkg, null, 2));

run('npm install --omit=dev --no-audit --no-fund --no-package-lock', staging);
const vsce = path.join(extensionDir, '..', 'node_modules', '.bin', process.platform === 'win32' ? 'vsce.cmd' : 'vsce');
run(`"${vsce}" package --out "${path.join(extensionDir, `codeguardian-ai-extension-${pkg.version}.vsix`)}"`, staging);
fs.rmSync(staging, { recursive: true, force: true });
