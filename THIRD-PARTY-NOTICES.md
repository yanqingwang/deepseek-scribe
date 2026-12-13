# Third-party notices

## Gemini Scribe

This plugin is **not** a fork of Gemini Scribe. Its feature set and interaction
model (chat sidebar, vault-aware agent tools with write approval, inline
rewrite, note summarisation, bilingual UI) are **inspired by** Gemini Scribe,
which is MIT-licensed. No source file from Gemini Scribe is copied; the code in
`src/` was written for the DeepSeek API.

Included here because the design borrows heavily from it, as the MIT licence
requires attribution for any derived material:

```
MIT License

Copyright (c) 2024 Allen Hutchison

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

- Gemini Scribe: https://github.com/allenhutchison/obsidian-gemini

## AI Vault Agent CN

The agent/profile settings model (named agents, provider presets, wire protocol switch,
proxy field) follows **AI Vault Agent CN** (`code/opensource-AI-vault-agent`, MIT,
Copyright (c) 2026 rosswang). `src/proxyFetch.ts` is adapted from that plugin's
`proxyFetch.ts` so both behave identically behind an HTTP proxy.

```
MIT License

Copyright (c) 2026 rosswang
```

## DeepSeek API

Calls go to the user's own DeepSeek account (`https://api.deepseek.com`).
This project is not affiliated with DeepSeek.
