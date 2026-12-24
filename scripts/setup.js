// npm run setup: creates .env if it is missing, then checks everything Shade needs to start.
// Safe to re-run: it never overwrites .env and never prints the key.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const at = (...p) => path.join(root, ...p);
const problems = [];

if (process.platform !== 'win32' || process.arch !== 'x64') {
    problems.push(`Shade needs 64-bit (x64) Windows and x64 Node.js; this is ${process.platform} ${process.arch}.`);
}

for (const file of [
    'node_modules/electron/dist/electron.exe',
    'node_modules/koffi/package.json',
    'node_modules/marked/lib/marked.umd.js',
    'node_modules/dompurify/dist/purify.min.js',
]) {
    if (!fs.existsSync(at(file))) problems.push(`Missing ${file}. Run: npm ci`);
}
if (!fs.existsSync(at('native/clickkeeper.dll'))) {
    problems.push('Missing native/clickkeeper.dll. Restore it with: git checkout -- native/clickkeeper.dll');
}

if (!fs.existsSync(at('.env'))) {
    fs.copyFileSync(at('.env.example'), at('.env'));
    console.log('Created .env');
}
// Same places Shade itself reads the key from (see loadEnv in main.js).
const files = [at('.env'), path.join(process.env.APPDATA || root, 'Shade', '.env')];
const hasKey =
    !!process.env.OPENAI_API_KEY ||
    files.some(f => fs.existsSync(f) && /^[ \t]*OPENAI_API_KEY[ \t]*=[ \t]*\S/m.test(fs.readFileSync(f, 'utf8')));
if (!hasKey) problems.push(`No OpenAI key. Set OPENAI_API_KEY in ${at('.env')}`);

if (problems.length) {
    console.error('Not ready yet:\n' + problems.map(p => ' - ' + p).join('\n'));
    process.exit(1);
}
console.log('Ready. Start Shade with: npm start (or double-click Shade.vbs)');
