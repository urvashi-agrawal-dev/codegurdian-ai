# CodeGuardian AI

**Context-aware AI code review and debugging assistant for VS Code (JavaScript and TypeScript).**

CodeGuardian AI finds errors in JavaScript/TypeScript files as you type, and uses a real large language model (LLM) to explain them, suggest fixes that you review before they are applied, generate unit tests, and write documentation comments.

> Final-year major project prototype. This README separates what is **implemented and tested** from what is **planned**.

---

## Features

### Implemented

| Feature | What it does | How it is verified |
|---|---|---|
| Real-time error detection | ESLint (`eslint:recommended` + security/style rules, TypeScript parser for `.ts`), the TypeScript compiler (type errors from the *unsaved* editor text) and pattern rules. Results appear as squiggles, in the Problems panel and in the CodeGuardian side panel. | Unit tests run real ESLint and the real TypeScript language service on sample files |
| AI error explanation | Sends the error message, file name, line/column, ±15 lines of numbered code, the enclosing function, imports and (if allowed) related local files to the LLM. Shows *what is wrong*, *root cause*, *why it happens*, *how to fix it* and *how to prevent it* in the side panel. | Unit and HTTP integration tests with a local mock provider |
| AI fix with approval | The LLM returns a replacement for a specific line range. CodeGuardian validates it (range inside the code it was shown, not empty, not a no-op, file not changed since), opens a side-by-side **diff**, and only edits the file (via `WorkspaceEdit`) when you click **Apply Fix**. **Reject** leaves the file untouched; Undo reverts an applied fix. | Tests check that nothing is written before approval, after rejection, or when the file changed |
| AI test generation | Finds the function at the cursor (or asks you to pick one), detects Vitest / Jest / Mocha / `node:test` from the nearest `package.json`, and asks the LLM for normal, edge and error cases. The tests open in an **unsaved** editor tab; they are saved only where you choose in the save dialog. Generated tests are **not run automatically**. | Unit tests with mocked API responses |
| AI documentation comments | Writes a JSDoc/TSDoc comment for the function at the cursor, shown as a diff that you apply or reject. | Unit tests |
| Provider-independent AI service | One reusable service for Groq, OpenAI, Google Gemini, OpenRouter, Anthropic Claude, local Ollama, or any OpenAI-compatible endpoint. Timeouts, cancellation, retry with backoff on HTTP 429/5xx (honours `Retry-After`), clear messages for missing/invalid keys, rate limits, network errors and invalid responses. | Unit tests per error type; integration test over real HTTP to a local server |
| Secure API-key storage | Keys are stored in VS Code **SecretStorage** (your OS keychain) or read from environment variables. There is no API-key setting, so keys never end up in `settings.json` or in Git. Keys are redacted from error messages. | Unit tests |
| Side panel | Activity-bar view listing the active file's issues (click to jump, **Explain** / **Fix** per issue), loading / success / error states, fix review buttons, generated-test summary, session stats. All AI text is HTML-escaped and the webview has a strict Content-Security-Policy. | Rendering tests |
| Quick fixes | Light-bulb actions *Explain with CodeGuardian AI* and *Fix with CodeGuardian AI* on CodeGuardian diagnostics **and** on diagnostics from other tools (for example VS Code's built-in TypeScript checker). | Activation smoke test |
| Session summary and feedback | Counts explanations, fixes applied/rejected, tests and docs generated; *Was this helpful?* buttons; fix acceptance rate is stored across sessions and used to ask the AI for smaller fixes when most fixes were rejected. | Unit tests |

### Planned (not implemented)

- Chat with the AI about the codebase
- Retrieval-augmented context (embeddings / ChromaDB) and a backend server with a database
- Running generated tests automatically and reporting results
- Team-level insights dashboard, GitHub integration
- Performance analysis and refactoring suggestions
- Languages other than JavaScript/TypeScript

---

## Technology stack

- **Extension:** TypeScript, VS Code Extension API (webview view, code actions, diagnostics, `WorkspaceEdit`, `SecretStorage`, virtual documents for diffs)
- **Static analysis:** ESLint 8 + `@typescript-eslint/parser`, TypeScript 5 language service
- **AI:** OpenAI-compatible Chat Completions over `fetch` (Groq, OpenAI, Gemini, OpenRouter, Ollama, custom) and the official `@anthropic-ai/sdk` for Claude
- **Tests:** Vitest with an in-memory `vscode` stand-in
- **Repository layout:** npm workspaces

```
codeguardian/
├─ extension/            VS Code extension
│  └─ src/
│     ├─ ai/             AI service, providers, prompts, response parsers (no VS Code imports)
│     ├─ analyzers/      ESLint, TypeScript and pattern analyzers
│     ├─ commands/       command registration and the Explain / Fix / Tests / Docs controller
│     ├─ context/        code context extraction (window, enclosing function, imports, related files)
│     ├─ fix/            fix validation, diff preview and approval
│     ├─ services/       settings + secret storage, session tracking
│     ├─ webview/        side panel
│     └─ test/           automated tests
├─ shared/               shared TypeScript types
└─ demo/                 sample project with deliberate bugs for demonstrations
```

---

## Installation

Requirements: **Node.js 18 or newer** (tested with Node 22), **VS Code 1.80 or newer**, Git.

```bash
git clone <your-repository-url> codeguardian
cd codeguardian
npm install        # installs all workspaces
npm run build      # builds shared/ then extension/
```

## Configuration and API-key setup

1. Pick a provider (default **Groq**, which has a free tier). Command Palette → **CodeGuardian: Choose AI Provider**, or set `codeguardian.ai.provider`.
2. Get a key from the provider:

   | Provider (`codeguardian.ai.provider`) | Get a key | Default model |
   |---|---|---|
   | `groq` | https://console.groq.com/keys | `llama-3.3-70b-versatile` |
   | `gemini` | https://aistudio.google.com/apikey | `gemini-2.5-flash` |
   | `openai` | https://platform.openai.com/api-keys | `gpt-5.4-mini` |
   | `openrouter` | https://openrouter.ai/keys | `openai/gpt-oss-120b` |
   | `anthropic` | https://platform.claude.com/settings/keys | `claude-opus-5-5` |
   | `ollama` | no key; install Ollama and run `ollama pull qwen2.5-coder:7b` | `qwen2.5-coder:7b` |
   | `custom` | any OpenAI-compatible server; set `codeguardian.ai.baseUrl` and `codeguardian.ai.model` | – |

3. Store the key, either:
   - **Recommended:** Command Palette → **CodeGuardian: Set AI API Key**. It is saved in your OS keychain through VS Code SecretStorage.
   - **Or** an environment variable in the shell you start VS Code from: `CODEGUARDIAN_API_KEY`, or the provider's own variable (`GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`). See `.env.example`. VS Code does not read `.env` files by itself.
4. Check it: **CodeGuardian: Test AI Connection**.

Model names change over time. If the provider reports that the default model was not found, set `codeguardian.ai.model` to a current model from the provider's model list.

Other settings: `codeguardian.ai.timeoutSeconds` (60), `codeguardian.ai.maxRetries` (2), `codeguardian.tests.framework` (`auto`), `codeguardian.privacy.allowRepositoryContext` (send imports, enclosing function and related files; on by default), `codeguardian.analysis.*` (enable ESLint / TypeScript analysis, debounce, analyse on save).

**Privacy:** code is sent to the AI provider only when you run Explain, Fix, Generate Tests, Generate Documentation or Test AI Connection. Real-time detection runs locally.

## Running the extension

1. Open the **repository root** folder in VS Code.
2. Press **F5** (launch configuration *Run CodeGuardian Extension*). It builds the project and opens an Extension Development Host window with the `demo/` folder.
3. Or install the packaged extension: `npm run package` creates `extension/codeguardian-ai-extension-0.1.0.vsix`; install it with *Extensions → … → Install from VSIX*.

### Demo script

1. In the development window, click the **CodeGuardian** shield in the activity bar. Run **CodeGuardian: Choose AI Provider** and **Set AI API Key** if the header says `key: not set`.
2. Open `demo/src/cart.js`. Squiggles appear; the panel lists the issues, including `'item' is not defined` on line 6.
3. Click **Explain** next to that issue (or put the cursor on it and use the light bulb → *Explain with CodeGuardian AI*). The panel shows a spinner, then the explanation.
4. Click **Fix**. A diff opens beside the file. Click **Apply Fix** (panel or notification) or **Reject**. After applying, the error disappears; Ctrl+Z / Cmd+Z undoes it.
5. Open `demo/src/users.ts` to show TypeScript errors (`TS2322`, `TS2741`). Fix one in the editor without saving: the squiggle disappears immediately.
6. Open `demo/src/math.ts`, put the cursor inside `divide`, and run **CodeGuardian: Generate Tests with AI** (editor right-click menu). Review the tests in the new tab, then **Save Test File…**. To run them: `cd demo && npm install && npx vitest run`.
7. With the cursor in `average`, run **Generate Documentation Comment with AI** and apply the diff.
8. Run **CodeGuardian: Show Session Summary**.
9. To show error handling: run **CodeGuardian: Remove Stored AI API Key** and click Explain again; the panel shows *No API key found* with a **Set API Key** button.

## Running tests

```bash
npm test                                   # all automated tests (Vitest)
npm run lint                               # ESLint on the extension source
npm run typecheck:tests --workspace extension
```

The tests mock every external AI call (no key or network needed). They include an integration test that sends real HTTP requests to a local mock provider.

## Current limitations

- **Not observed in a running VS Code during development:** the automated tests use an in-memory stand-in for the `vscode` API, and the build environment could not download VS Code. Panel layout, diff view, notifications and light-bulb menus must be checked manually (demo script above).
- **No live AI call was made during development**, because no provider API key was available there. The HTTP protocol is covered by tests against a local mock server; the first real call happens when you add a key.
- The quality of explanations, fixes and tests depends on the model. Fixes can be wrong: review the diff. Generated tests are not executed by CodeGuardian.
- A fix can only change a contiguous block of lines in the current file (up to the enclosing function, max about 120 lines).
- Real-time detection is rule-based (ESLint, TypeScript, patterns); it does not find logic bugs such as off-by-one errors. Use Explain/Fix on a reported issue for AI help.
- The `.vsix` is not bundled (about 11 MB) because ESLint is loaded with dynamic `require`s.
- Only JavaScript, TypeScript, JSX and TSX are supported.

## License

MIT — see [LICENSE](LICENSE).
