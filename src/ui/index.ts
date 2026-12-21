import { styles } from './styles.ts';
import { script } from './script.ts';

let cachedHash: Promise<string> | undefined;
export function scriptHash(): Promise<string> {
  return (cachedHash ??= crypto.subtle
    .digest('SHA-256', new TextEncoder().encode(script))
    .then((buf) => btoa(String.fromCharCode(...new Uint8Array(buf)))));
}

export const page = `<!doctype html>
<html lang="ja">
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>CueLoop · 判断待ち</title>
  <style>${styles}</style>
  <header>
    <div class="brand"><strong>CueLoop</strong><span class="env-pill">ローカル検証</span></div>
    <button id="refresh" type="button">更新</button>
  </header>
  <form id="login">
    <label>人間用 PIN<input type="password" autocomplete="off" required id="pin" /></label
    ><button class="primary">Inbox を開く</button>
  </form>
  <div id="health" class="health" aria-live="polite"></div>
  <nav aria-label="カード状態"></nav>
  <div id="msg" role="status"></div>
  <main></main>
  <script>${script}</script>
</html>
`;
