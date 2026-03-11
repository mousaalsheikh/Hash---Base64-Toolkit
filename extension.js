'use strict';

const crypto = require('crypto');
const vscode = require('vscode');

const VIEW_TYPE = 'hashBase64Toolkit.sidebarView';
const MASK_64 = (1n << 64n) - 1n;
const KECCAK_ROUND_CONSTANTS = [
  0x0000000000000001n,
  0x0000000000008082n,
  0x800000000000808an,
  0x8000000080008000n,
  0x000000000000808bn,
  0x0000000080000001n,
  0x8000000080008081n,
  0x8000000000008009n,
  0x000000000000008an,
  0x0000000000000088n,
  0x0000000080008009n,
  0x000000008000000an,
  0x000000008000808bn,
  0x800000000000008bn,
  0x8000000000008089n,
  0x8000000000008003n,
  0x8000000000008002n,
  0x8000000000000080n,
  0x000000000000800an,
  0x800000008000000an,
  0x8000000080008081n,
  0x8000000000008080n,
  0x0000000080000001n,
  0x8000000080008008n
];
const KECCAK_ROTATION_OFFSETS = [
  0, 1, 62, 28, 27,
  36, 44, 6, 55, 20,
  3, 10, 43, 25, 39,
  41, 45, 15, 21, 8,
  18, 2, 61, 56, 14
];

/**
 * @param {import('vscode').ExtensionContext} context
 */
function activate(context) {
  const sidebarProvider = new HashBase64ViewProvider();

  const openPanelCommand = vscode.commands.registerCommand('hashBase64Toolkit.open', () => {
    const panel = vscode.window.createWebviewPanel(
      'hashBase64Toolkit',
      'Hash & Base64 Toolkit',
      vscode.ViewColumn.One,
      {
        enableScripts: true
      }
    );

    configureWebview(panel.webview);
  });

  const focusSidebarCommand = vscode.commands.registerCommand('hashBase64Toolkit.focus', async () => {
    await vscode.commands.executeCommand(`${VIEW_TYPE}.focus`);
  });

  const copySelectionCommand = vscode.commands.registerCommand('hashBase64Toolkit.hashSelection', async () => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      await vscode.window.showInformationMessage('Open a file and select text to send it to the toolkit.');
      return;
    }

    const selection = editor.document.getText(editor.selection);
    const input = selection || editor.document.getText();

    if (!input) {
      await vscode.window.showInformationMessage('No text found in the current editor.');
      return;
    }

    await vscode.commands.executeCommand(`${VIEW_TYPE}.focus`);
    sidebarProvider.setInput(input);
  });

  const viewRegistration = vscode.window.registerWebviewViewProvider(VIEW_TYPE, sidebarProvider, {
    webviewOptions: {
      retainContextWhenHidden: true
    }
  });

  const statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.text = '$(shield) Hash Toolkit';
  statusBarItem.tooltip = 'Open Hash & Base64 Toolkit';
  statusBarItem.command = 'hashBase64Toolkit.focus';
  statusBarItem.show();

  // Make startup testing obvious in the Extension Development Host.
  setTimeout(() => {
    void vscode.commands.executeCommand('hashBase64Toolkit.focus');
  }, 300);

  context.subscriptions.push(
    statusBarItem,
    viewRegistration,
    copySelectionCommand,
    focusSidebarCommand,
    openPanelCommand
  );
}

class HashBase64ViewProvider {
  constructor() {
    this.view = undefined;
    this.pendingInput = '';
  }

  /**
   * @param {import('vscode').WebviewView} webviewView
   */
  resolveWebviewView(webviewView) {
    this.view = webviewView;
    configureWebview(webviewView.webview);

    if (this.pendingInput) {
      this.postGenerate(this.pendingInput);
    }
  }

  /**
   * @param {string} input
   */
  setInput(input) {
    this.pendingInput = input;
    this.postGenerate(input);
  }

  /**
   * @param {string} input
   */
  postGenerate(input) {
    if (!this.view) {
      return;
    }

    void this.view.webview.postMessage({
      type: 'setInput',
      value: input
    });

    void this.view.webview.postMessage({
      type: 'results',
      results: buildResults(input)
    });
  }
}

function deactivate() {}

/**
 * @param {import('vscode').Webview} webview
 */
function configureWebview(webview) {
  webview.options = { enableScripts: true };
  webview.html = getWebviewHtml(webview);
  webview.onDidReceiveMessage(async (message) => {
    if (!message || typeof message.type !== 'string') {
      return;
    }

    switch (message.type) {
      case 'generate': {
        const input = typeof message.value === 'string' ? message.value : '';
        await webview.postMessage({
          type: 'results',
          results: buildResults(input)
        });
        break;
      }
      case 'copy': {
        const value = typeof message.value === 'string' ? message.value : '';
        await vscode.env.clipboard.writeText(value);
        await webview.postMessage({
          type: 'copied',
          value
        });
        break;
      }
      default:
        break;
    }
  });
}

function buildResults(input) {
  const algorithms = [
    ['MD5', 'md5'],
    ['SHA1', 'sha1'],
    ['SHA224', 'sha224'],
    ['SHA256', 'sha256'],
    ['SHA384', 'sha384'],
    ['SHA512', 'sha512'],
    ['SHA3-224', 'sha3-224'],
    ['SHA3-256', 'sha3-256'],
    ['SHA3-384', 'sha3-384'],
    ['SHA3-512', 'sha3-512'],
    ['RIPEMD160', 'ripemd160']
  ];

  const utf8Buffer = Buffer.from(input, 'utf8');
  const base64 = utf8Buffer.toString('base64');
  const base64Url = base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');

  return [
    ...algorithms.map(([label, algorithm]) => ({
      label,
      value: digest(input, algorithm)
    })),
    { label: 'Base64', value: base64 },
    { label: 'Base64 URL', value: base64Url },
    { label: 'Hex', value: utf8Buffer.toString('hex') },
    { label: 'Binary', value: toBinary(input) }
  ];
}

function digest(input, algorithm) {
  try {
    return crypto.createHash(algorithm).update(input, 'utf8').digest('hex');
  } catch (error) {
    if (algorithm.startsWith('sha3-')) {
      const bits = Number(algorithm.split('-')[1]);
      return sha3(input, bits);
    }

    return `Not supported in this runtime: ${algorithm}`;
  }
}

function sha3(input, outputBits) {
  const validOutputBits = new Set([224, 256, 384, 512]);
  if (!validOutputBits.has(outputBits)) {
    throw new Error(`Unsupported SHA3 size: ${outputBits}`);
  }

  const rateBytes = (1600 - (outputBits * 2)) / 8;
  const suffix = 0x06;
  const state = new Array(25).fill(0n);
  const message = Buffer.from(input, 'utf8');
  const padded = applySha3Padding(message, rateBytes, suffix);

  for (let offset = 0; offset < padded.length; offset += rateBytes) {
    const block = padded.subarray(offset, offset + rateBytes);

    for (let index = 0; index < rateBytes / 8; index += 1) {
      state[index] ^= readLaneLittleEndian(block, index * 8);
    }

    keccakF1600(state);
  }

  return squeezeState(state, rateBytes, outputBits / 8).toString('hex');
}

function applySha3Padding(message, rateBytes, suffix) {
  const bytes = Array.from(message);
  bytes.push(suffix);

  while (bytes.length % rateBytes !== rateBytes - 1) {
    bytes.push(0x00);
  }

  bytes.push(0x80);
  return Buffer.from(bytes);
}

function readLaneLittleEndian(buffer, offset) {
  let value = 0n;

  for (let index = 0; index < 8; index += 1) {
    const byte = buffer[offset + index] || 0;
    value |= BigInt(byte) << BigInt(index * 8);
  }

  return value;
}

function writeLaneLittleEndian(buffer, offset, lane) {
  for (let index = 0; index < 8; index += 1) {
    buffer[offset + index] = Number((lane >> BigInt(index * 8)) & 0xffn);
  }
}

function squeezeState(state, rateBytes, outputBytes) {
  const output = Buffer.alloc(outputBytes);
  let outputOffset = 0;

  while (outputOffset < outputBytes) {
    const block = Buffer.alloc(rateBytes);

    for (let index = 0; index < rateBytes / 8; index += 1) {
      writeLaneLittleEndian(block, index * 8, state[index]);
    }

    const remaining = outputBytes - outputOffset;
    const chunkSize = Math.min(remaining, rateBytes);
    block.copy(output, outputOffset, 0, chunkSize);
    outputOffset += chunkSize;

    if (outputOffset < outputBytes) {
      keccakF1600(state);
    }
  }

  return output;
}

function keccakF1600(state) {
  for (let round = 0; round < 24; round += 1) {
    const c = new Array(5).fill(0n);
    const d = new Array(5).fill(0n);
    const b = new Array(25).fill(0n);

    for (let x = 0; x < 5; x += 1) {
      c[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }

    for (let x = 0; x < 5; x += 1) {
      d[x] = c[(x + 4) % 5] ^ rotl64(c[(x + 1) % 5], 1);
    }

    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        state[x + (5 * y)] = (state[x + (5 * y)] ^ d[x]) & MASK_64;
      }
    }

    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const index = x + (5 * y);
        const newX = y;
        const newY = (2 * x + 3 * y) % 5;
        b[newX + (5 * newY)] = rotl64(state[index], KECCAK_ROTATION_OFFSETS[index]);
      }
    }

    for (let x = 0; x < 5; x += 1) {
      for (let y = 0; y < 5; y += 1) {
        const index = x + (5 * y);
        state[index] = (
          b[index] ^
          ((~b[((x + 1) % 5) + (5 * y)]) & b[((x + 2) % 5) + (5 * y)])
        ) & MASK_64;
      }
    }

    state[0] = (state[0] ^ KECCAK_ROUND_CONSTANTS[round]) & MASK_64;
  }
}

function rotl64(value, shift) {
  if (shift === 0) {
    return value & MASK_64;
  }

  const amount = BigInt(shift);
  return ((value << amount) | (value >> (64n - amount))) & MASK_64;
}

function toBinary(input) {
  return Array.from(Buffer.from(input, 'utf8'))
    .map((byte) => byte.toString(2).padStart(8, '0'))
    .join(' ');
}

/**
 * @param {import('vscode').Webview} webview
 */
function getWebviewHtml(webview) {
  const nonce = getNonce();

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta
    http-equiv="Content-Security-Policy"
    content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';"
  />
  <title>Hash & Base64 Toolkit</title>
  <style>
    :root {
      color-scheme: light dark;
      --border: rgba(148, 163, 184, 0.22);
      --text: #e5eefb;
      --muted: #9fb0cb;
      --accent: #f59e0b;
      --accent-strong: #d97706;
      --shadow: 0 20px 40px rgba(15, 23, 42, 0.35);
    }

    * {
      box-sizing: border-box;
    }

    body {
      margin: 0;
      min-height: 100vh;
      font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:
        radial-gradient(circle at top left, rgba(245, 158, 11, 0.18), transparent 26%),
        radial-gradient(circle at top right, rgba(34, 197, 94, 0.12), transparent 24%),
        linear-gradient(180deg, #0b1220 0%, #0f172a 100%);
      color: var(--text);
      padding: 16px;
    }

    .shell {
      display: grid;
      gap: 16px;
    }

    .hero {
      background: linear-gradient(135deg, rgba(17, 24, 39, 0.96), rgba(23, 32, 51, 0.92));
      border: 1px solid var(--border);
      border-radius: 20px;
      padding: 18px;
      box-shadow: var(--shadow);
    }

    .hero h1 {
      margin: 0 0 8px;
      font-size: clamp(24px, 4vw, 34px);
      letter-spacing: -0.04em;
    }

    .hero p {
      margin: 0;
      color: var(--muted);
      line-height: 1.45;
      font-size: 13px;
    }

    .composer {
      display: grid;
      gap: 12px;
      margin-top: 16px;
    }

    textarea {
      width: 100%;
      min-height: 110px;
      resize: vertical;
      border-radius: 16px;
      border: 1px solid var(--border);
      background: rgba(15, 23, 42, 0.86);
      color: var(--text);
      padding: 14px;
      font: inherit;
      line-height: 1.5;
      outline: none;
    }

    textarea:focus {
      border-color: rgba(245, 158, 11, 0.7);
      box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.15);
    }

    .actions {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }

    button {
      border: 0;
      border-radius: 999px;
      padding: 10px 14px;
      font: inherit;
      font-weight: 600;
      cursor: pointer;
    }

    .generate {
      background: linear-gradient(135deg, var(--accent), var(--accent-strong));
      color: #1f2937;
    }

    .clear {
      background: rgba(148, 163, 184, 0.14);
      color: var(--text);
      border: 1px solid var(--border);
    }

    .meta {
      color: var(--muted);
      font-size: 12px;
    }

    .grid {
      display: grid;
      gap: 12px;
    }

    .card {
      background: rgba(17, 24, 39, 0.88);
      border: 1px solid var(--border);
      border-radius: 18px;
      padding: 14px;
      box-shadow: var(--shadow);
      display: grid;
      gap: 10px;
    }

    .card-head {
      display: flex;
      justify-content: space-between;
      gap: 10px;
      align-items: center;
    }

    .label {
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.1em;
      color: #f8d48b;
    }

    .copy {
      background: rgba(34, 197, 94, 0.16);
      color: #bbf7d0;
      border: 1px solid rgba(34, 197, 94, 0.28);
      padding: 7px 10px;
    }

    .copy.copied {
      background: rgba(245, 158, 11, 0.22);
      color: #fde68a;
      border-color: rgba(245, 158, 11, 0.35);
    }

    .value {
      margin: 0;
      padding: 10px 12px;
      border-radius: 12px;
      background: rgba(15, 23, 42, 0.95);
      border: 1px solid rgba(148, 163, 184, 0.16);
      color: var(--text);
      overflow-wrap: anywhere;
      white-space: pre-wrap;
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
      line-height: 1.5;
      min-height: 48px;
    }

    .empty {
      border: 1px dashed var(--border);
      border-radius: 18px;
      padding: 22px 16px;
      text-align: center;
      color: var(--muted);
      background: rgba(17, 24, 39, 0.48);
    }
  </style>
</head>
<body>
  <main class="shell">
    <section class="hero">
      <h1>Hash & Base64 Toolkit</h1>
      <p>Generate hashes and encodings in one place, then copy any result.</p>
      <div class="composer">
        <textarea id="input" placeholder="Type or paste text here..."></textarea>
        <div class="actions">
          <button class="generate" id="generate">Generate</button>
          <button class="clear" id="clear">Clear</button>
        </div>
        <div class="meta">Tip: use the status bar button or the editor title action to send selected text here.</div>
      </div>
    </section>
    <section id="results" class="grid"></section>
  </main>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    const input = document.getElementById('input');
    const results = document.getElementById('results');
    const generate = document.getElementById('generate');
    const clear = document.getElementById('clear');

    function render(items) {
      if (!items.length) {
        results.innerHTML = '<div class="empty">No values generated yet.</div>';
        return;
      }

      results.innerHTML = items.map((item, index) => \`
        <article class="card">
          <div class="card-head">
            <div class="label">\${escapeHtml(item.label)}</div>
            <button class="copy" data-index="\${index}">Copy</button>
          </div>
          <pre class="value">\${escapeHtml(item.value)}</pre>
        </article>
      \`).join('');

      Array.from(document.querySelectorAll('.copy')).forEach((button) => {
        button.addEventListener('click', () => {
          const item = items[Number(button.dataset.index)];
          vscode.postMessage({ type: 'copy', value: item.value });
        });
      });
    }

    function sendGenerate() {
      vscode.postMessage({ type: 'generate', value: input.value });
    }

    function escapeHtml(value) {
      return String(value)
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;')
        .replaceAll("'", '&#39;');
    }

    generate.addEventListener('click', sendGenerate);
    clear.addEventListener('click', () => {
      input.value = '';
      sendGenerate();
      input.focus();
    });

    input.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        sendGenerate();
      }
    });

    window.addEventListener('message', (event) => {
      const message = event.data;

      if (message.type === 'results') {
        render(message.results);
      }

      if (message.type === 'setInput') {
        input.value = message.value || '';
      }

      if (message.type === 'copied') {
        const matchingButtons = Array.from(document.querySelectorAll('.copy'));
        const clickedButton = matchingButtons.find((button) => {
          const index = Number(button.dataset.index);
          const valueNode = button.closest('.card')?.querySelector('.value');
          return valueNode && valueNode.textContent === message.value && Number.isInteger(index);
        });

        if (clickedButton) {
          const previousText = clickedButton.textContent;
          clickedButton.textContent = 'Copied';
          clickedButton.classList.add('copied');

          window.setTimeout(() => {
            clickedButton.textContent = previousText;
            clickedButton.classList.remove('copied');
          }, 1200);
        }
      }
    });

    render([]);
    input.focus();
  </script>
</body>
</html>`;
}

function getNonce() {
  const characters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let value = '';

  for (let index = 0; index < 32; index += 1) {
    value += characters.charAt(Math.floor(Math.random() * characters.length));
  }

  return value;
}

module.exports = {
  activate,
  deactivate
};
