export const page = String.raw`<!doctype html>
<html lang="ja">
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>CueLoop · 判断待ち</title>
  <style>
    * {
      box-sizing: border-box;
    }
    body {
      margin: auto;
      padding: 22px 16px 70px;
      max-width: 650px;
      background: #f6f6f2;
      color: #183733;
      font: 15px/1.65 system-ui;
      overflow-wrap: anywhere;
    }
    header,
    nav,
    .row {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    header {
      justify-content: space-between;
      margin-bottom: 24px;
    }
    strong {
      font-size: 22px;
      letter-spacing: -1px;
    }
    strong:before {
      content: "↻";
      color: #008473;
      margin-right: 7px;
    }
    small,
    label {
      color: #496861;
      font-size: 13px;
    }
    article,
    form {
      background: white;
      border: 1px solid #d8e1db;
      border-radius: 18px;
      padding: 20px;
      margin: 14px 0;
      box-shadow: 0 3px 10px #14352e06;
    }
    h2 {
      font-size: 19px;
      line-height: 1.5;
      margin: 7px 0 15px;
    }
    input,
    textarea,
    select,
    button {
      background: white;
      font: inherit;
      font-size: 16px;
      color: inherit;
      border: 1px solid #cbd9d1;
      border-radius: 10px;
      padding: 10px;
      max-width: 100%;
    }
    input:not([type="checkbox"]),
    textarea,
    select {
      display: block;
      width: 100%;
      margin: 8px 0;
    }
    button {
      cursor: pointer;
      font-weight: 600;
    }
    button:disabled {
      opacity: 0.5;
    }
    .primary,
    [aria-pressed="true"] {
      background: #126253;
      color: white;
      border-color: #126253;
    }
    .primary {
      width: 100%;
      margin-top: 10px;
    }
    nav {
      overflow: auto;
      padding: 2px;
    }
    nav button {
      font-size: 13px;
      white-space: nowrap;
      border-radius: 30px;
    }
    blockquote {
      margin: 10px 0;
      padding: 10px 14px;
      background: #f2f6f3;
      border-left: 3px solid #70a198;
      white-space: pre-wrap;
    }
    .scope {
      background: #fff8e7;
      padding: 12px;
      margin-top: 12px;
      border-radius: 10px;
      font-size: 14px;
    }
    #msg {
      color: #a13417;
    }
    pre {
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 14px;
    }
  </style>
  <header>
    <strong>CueLoop</strong><small>ローカル検証</small><button id="refresh">更新</button>
  </header>
  <form id="login">
    <label>人間用 PIN<input type="password" autocomplete="off" required id="pin" /></label
    ><button class="primary">Inbox を開く</button>
  </form>
  <small id="health" aria-live="polite"></small><nav></nav>
  <div id="msg" role="status"></div>
  <main></main>
  <script>
    const $ = (s) => document.querySelector(s),
      groups = ["判断待ち", "PCで確認", "作業中", "結果", "静観・終了"];
    const access = !$("#login");
    let pin = "",
      items = [],
      view = 0;
    function el(parent, tag, value, cls) {
      const n = document.createElement(tag);
      if (value !== undefined) n.textContent = value;
      if (cls) n.className = cls;
      parent.append(n);
      return n;
    }
    function group(c) {
      return c.status === "pending"
        ? 0
        : c.status === "deferred_to_pc"
          ? 1
          : ["leased", "pending_pickup"].includes(c.delivery_status)
            ? 2
            : c.delivery_status === "not_required"
              ? 4
              : 3;
    }
    async function api(body) {
      const r = await fetch("/api/human/" + (body ? "submit_decision" : "inbox"), {
        method: body ? "POST" : "GET",
        headers: { ...(access?{"X-CueLoop-CSRF":"1"}:{"X-Human-Pin":pin}), "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!r.ok)
        throw Error(
          r.status === 401
            ? (access?"再ログインしてください":"PINを確認してください")
            : (await r.json()).code + " ・ 更新して内容を確認してください",
        );
      return r.json();
    }
    async function load() {
      try {
        const inbox=await api();
        items=inbox.items;
        const h=inbox.health,age=(ms)=>Math.floor(ms/60000)+"分";
        $("#health").textContent="最終Pull "+(h.last_pull_at?age(Date.now()-h.last_pull_at)+"前":"未取得")+" · 最長未受領 "+(h.oldest_pending_ms==null?"なし":age(h.oldest_pending_ms))+" · 購読 "+h.active_subscriptions+"件";
        if(!access) $("#login").hidden = true;
        if(!access) $("#pin").value = "";
        $("#msg").textContent = "";
        render();
      } catch (e) {
        $("#msg").textContent = e.message;
      }
    }
    function render() {
      const main = $("main"),
        nav = $("nav");
      main.replaceChildren();
      nav.replaceChildren();
      groups.forEach((label, i) => {
        const btn = el(nav, "button", label + " " + items.filter((c) => group(c) === i).length);
        btn.setAttribute("aria-pressed", i === view);
        btn.onclick = () => {
          view = i;
          render();
        };
      });
      for (const c of items.filter((c) => group(c) === view)) {
        const b = JSON.parse(c.body),
          a = el(main, "article");
        el(a, "small", c.title + "　/　v" + c.revision);
        el(a, "h2", b.question);
        for (const f of b.facts) el(a, "blockquote", f.quote_or_fact + "  — " + f.source_label);
        if (b.diff_summary) el(a, "p", "変更点　" + b.diff_summary);
        if (b.unverified_assumptions?.length)
          el(a, "p", "未確認　" + b.unverified_assumptions.join("、"));
        if (c.instruction) el(a, "p", "前の回答　" + c.instruction);
        if (c.delivery_status)
          el(
            a,
            "small",
            {
              pending_pickup: "回答保存済み・未受領",
              leased: "受領済み",
              needs_reconciliation: "要照合・再実行停止中",
              failed: "失敗",
              completed: "結果あり",
            }[c.delivery_status] || "",
          );
        if (c.evidence) el(a, "pre", JSON.stringify(JSON.parse(c.evidence), null, 2));
        if (view > 1 && c.delivery_status !== "pending_pickup") continue;
        let choice;
        const opts = el(a, "div");
        for (const o of b.options || []) {
          const btn = el(opts, "button", o.label);
          btn.onclick = () => {
            choice = o.id;
            for (const n of opts.children) n.setAttribute("aria-pressed", n === btn);
          };
        }
        const note = el(a, "textarea");
        note.placeholder = "一言添える（任意）";
        const actions = el(a, "select");
        actions.setAttribute("aria-label", "判断");
        for (const [v, l] of Object.entries({
          proceed: "進める",
          steer: "指示を変えて進める",
          defer_to_pc: "PCで確認する",
          mute: "案件を静観する",
          resolve_elsewhere: "別経路で完了",
          cancel: "この依頼を取り消す",
        }))
          el(actions, "option", l).value = v;
        const label = el(a, "label"),
          wide = el(label, "input");
        wide.type = "checkbox";
        label.append(" 案件の今後の目的にも反映");
        const box = el(a, "div", undefined, "scope");
        el(box, "div", "変更　" + b.will_change.join("、"));
        el(box, "div", "触らない　" + b.will_not_touch.join("、"));
        const save = el(a, "button", "", "primary");
        const willExecute = () => ["proceed", "steer"].includes(actions.value);
        actions.onchange = () => {
          label.hidden = !willExecute();
          save.textContent =
            (view === 2 ? "回答を差し替え ・ " : "") + actions.selectedOptions[0].textContent;
        };
        actions.onchange();
        let previous = "",
          key;
        save.onclick = async () => {
          save.disabled = true;
          const x = {
            work_id: c.work_id,
            cue_id: c.cue_id,
            revision: c.revision,
            confirmed_state_version: c.confirmed_state_version,
            action_type: actions.value,
            execute: willExecute(),
            selected_option_id: choice,
            instruction: note.value.trim() || undefined,
            scope: !label.hidden && wide.checked ? "work_wide" : "one_off",
            replace_decision_id: view === 2 ? c.decision_id : undefined,
          };
          if (previous !== JSON.stringify(x)) {
            key = crypto.randomUUID();
            previous = JSON.stringify(x);
          }
          try {
            const result = await api({ ...x, idempotency_key: key });
            view =
              result.delivery_status === "pending_pickup"
                ? 2
                : actions.value === "defer_to_pc"
                  ? 1
                  : 4;
            await load();
          } catch (e) {
            $("#msg").textContent = e.message;
            save.disabled = false;
          }
        };
      }
      if (!main.children.length) el(main, "p", "該当するカードはありません。");
    }
    if(!access) $("#login").onsubmit = (e) => {
      e.preventDefault();
      pin = $("#pin").value;
      load();
    };
    $("#refresh").onclick = () => (access||pin) && load();
    if(access)load();
  </script>
</html>
`;
