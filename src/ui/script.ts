export const script = String.raw`
const $ = (s) => document.querySelector(s),
  groups = ["判断待ち", "PCで確認", "作業中", "結果", "静観・終了"];
const access = !$("#login");
let pin = "",
  items = [],
  view = 0;

function el(parent, tag, value, cls) {
  const n = document.createElement(tag);
  if (value !== undefined && value !== null) n.textContent = value;
  if (cls) n.className = cls;
  parent.append(n);
  return n;
}

function safeUrl(v) {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" || u.username || u.password) return null;
    return { href: u.href, host: u.hostname };
  } catch {
    return null;
  }
}

function addExternalLink(parent, label, parsedUrl, cls) {
  const a = el(parent, "a", label + " (" + parsedUrl.host + ") ↗", cls);
  a.href = parsedUrl.href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function formatAge(ms) {
  if (ms < 0) ms = 0;
  const min = Math.floor(ms / 60000);
  if (min < 1) return "たった今";
  if (min < 60) return min + "分";
  const hr = Math.floor(min / 60),
    remMin = min % 60;
  if (hr < 24) return hr + "時間" + (remMin ? remMin + "分" : "");
  const days = Math.floor(hr / 24),
    remHr = hr % 24;
  return days + "日" + (remHr ? remHr + "時間" : "");
}

function formatClock(ts) {
  const d = typeof ts === "number" ? new Date(ts) : new Date(Date.parse(ts));
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return (d.getMonth() + 1) + "/" + d.getDate() + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function parseJson(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isStalePending(c) {
  return (
    c.delivery_status === "pending_pickup" &&
    c.effective_confirmed_state_version != null &&
    c.effective_confirmed_state_version !== c.confirmed_state_version
  );
}

function group(c) {
  if (c.status === "pending") return 0;
  if (c.status === "deferred_to_pc") return 1;
  if (isStalePending(c)) return 4;
  if (["leased", "pending_pickup"].includes(c.delivery_status)) return 2;
  if (c.delivery_status === "not_required" || ["cancelled", "resolved_elsewhere"].includes(c.status)) return 4;
  return 3;
}

class LoginError extends Error {}

function showError(error, submitting = false) {
  const msg = $("#msg");
  msg.textContent = error.message;
  if (!(error instanceof LoginError)) return;
  const link = el(msg, "a", "再ログイン（別タブ）");
  link.href = "/";
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  if (submitting) el(msg, "div", "再送する前に、別タブで回答が反映されているか確認してください。");
  msg.scrollIntoView?.({ block: "nearest" });
}

async function api(body) {
  const r = await fetch("/api/human/" + (body ? "submit_decision" : "inbox"), {
    method: body ? "POST" : "GET",
    // Access can redirect to a different origin blocked by connect-src.
    redirect: access ? "manual" : "follow",
    headers: {
      ...(access ? { "X-CueLoop-CSRF": "1" } : { "X-Human-Pin": pin }),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  }).catch((error) => {
    if (!access) throw error;
    throw new LoginError("通信できません。接続を確認し、改善しない場合は再ログインしてください。 ");
  });
  const html = r.headers?.get("content-type")?.includes("text/html");
  if (access && (r.type === "opaqueredirect" || r.status === 401 || (r.ok && html)))
    throw new LoginError("認証の有効期限が切れた可能性があります。 ");
  if (html) throw Error("読み込めませんでした（HTTP " + r.status + "）。接続やアクセス権を確認してください。");
  if (!r.ok)
    throw Error(
      r.status === 401
        ? "PINを確認してください"
        : (await r.json()).code + " ・ 更新して内容を確認してください",
    );
  return r.json();
}

function renderHealth(h) {
  const bar = $("#health");
  bar.replaceChildren();
  const pullAge = h.last_pull_at ? Date.now() - h.last_pull_at : null;
  const pullText = pullAge == null ? "最終Pull 未取得" : "最終Pull " + formatAge(pullAge) + "前";
  el(bar, "span", pullText, pullAge != null && pullAge > 86400000 ? "health-stale" : "");
  el(bar, "span", "·");
  el(
    bar,
    "span",
    "最長未受領 " + (h.oldest_pending_ms == null ? "なし" : formatAge(h.oldest_pending_ms)),
    h.oldest_pending_ms != null && h.oldest_pending_ms > 300000 ? "health-stale" : "",
  );
  el(bar, "span", "·");
  el(
    bar,
    "span",
    "購読 " + h.active_subscriptions + "件",
    h.active_subscriptions === 0 ? "health-stale" : "",
  );
}

async function load() {
  try {
    const inbox = await api();
    items = inbox.items;
    renderHealth(inbox.health);
    if (!access) {
      $("#login").hidden = true;
      $("#pin").value = "";
    }
    $("#msg").textContent = "";
    render();
  } catch (e) {
    showError(e);
  }
}

function renderProvenance(parent, b, topFirst) {
  const sec = el(parent, "section", undefined, "provenance" + (topFirst ? " top-first" : ""));
  el(sec, "div", topFirst ? "先に確認する一次事実・背景" : "根拠・背景・未確認", "section-label");
  for (const f of b.facts || []) {
    const card = el(sec, "div", undefined, "fact-card");
    el(card, "div", f.quote_or_fact, "fact-quote");
    const meta = el(card, "div", undefined, "fact-meta");
    el(meta, "span", f.source_label);
    const ts = formatClock(f.observed_at);
    if (ts) el(meta, "span", "· " + ts);
    const parsed = safeUrl(f.source_id_or_url);
    if (parsed) addExternalLink(meta, "原文を開く", parsed);
  }
  if (b.diff_summary) {
    const p = el(sec, "p", undefined, "diff-note");
    el(p, "strong", "今回の背景・差分：");
    p.append(b.diff_summary);
  }
  if (b.unverified_assumptions?.length) {
    const box = el(sec, "div", undefined, "assumption-box");
    el(box, "strong", "未確認の前提：");
    box.append(b.unverified_assumptions.join(" ／ "));
  }
  if (b.non_blocking_work) el(sec, "div", "並行して進められること：" + b.non_blocking_work, "extra-note");
  if (b.side_note) el(sec, "div", "補足メモ：" + b.side_note, "extra-note");
}

function renderExecutionResult(parent, c) {
  const ev = parseJson(c.evidence);
  if (!ev) return;
  const box = el(parent, "div", undefined, "result-box");
  const statusMap = {
    applied_in_place: ["原本・作業先へ反映済み", "chip chip-ok"],
    prepared_safe_artifact: ["下書き・安全案を準備済み", "chip chip-dest"],
    unapplied: ["未反映（安全停止）", "chip chip-warn"],
    failed: ["実行失敗", "chip chip-danger"],
    unknown: ["結果不明・要照合", "chip chip-danger"],
  };
  const [label, cls] = statusMap[c.execution_status] || ["実行結果", "chip"];
  const head = el(box, "div", undefined, "meta-row");
  const headLeft = el(head, "div", undefined, "meta-left");
  el(headLeft, "span", label, cls);
  if (c.reconciled_at) el(headLeft, "span", "照合により確定", "chip chip-warn");
  if (c.decided_at) el(head, "span", "判断 " + formatClock(c.decided_at), "chip");
  if (ev.note) el(box, "p", ev.note);
  if (ev.applied_changes?.length) {
    el(box, "div", "変更したこと", "section-label");
    const ul = el(box, "ul", undefined, "scope-list");
    for (const s of ev.applied_changes) el(ul, "li", s);
  }
  if (ev.untouched_verified?.length) {
    el(box, "div", "触っていない確認", "section-label");
    const ul = el(box, "ul", undefined, "scope-list");
    for (const s of ev.untouched_verified) el(ul, "li", s);
  }
  if (ev.artifact_refs?.length) {
    el(box, "div", "成果物を開く", "section-label");
    const row = el(box, "div", undefined, "meta-left");
    for (const ref of ev.artifact_refs) {
      if (typeof ref === "string") {
        const parsed = safeUrl(ref);
        if (parsed) addExternalLink(row, "成果物を開く", parsed, "chip chip-dest");
        else el(row, "span", ref, "chip");
      } else if (ref && typeof ref === "object") {
        const refLabel = ref.label || ref.title || [ref.provider, ref.id].filter(Boolean).join(" ") || "成果物";
        const parsed = safeUrl(ref.url);
        if (parsed) addExternalLink(row, refLabel, parsed, "chip chip-dest");
        else el(row, "span", refLabel, "chip");
      }
    }
  }
  if (ev.copyable_patch) {
    const patch = el(box, "div", undefined, "patch-box");
    const pHead = el(patch, "div", undefined, "patch-head");
    el(pHead, "strong", "コピー用テキスト");
    const copyBtn = el(pHead, "button", "コピー");
    copyBtn.type = "button";
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(ev.copyable_patch);
        copyBtn.textContent = "コピー済み";
        setTimeout(() => (copyBtn.textContent = "コピー"), 1500);
      } catch {
        copyBtn.textContent = "手動コピーしてください";
      }
    };
    el(patch, "pre", ev.copyable_patch, "patch-body");
  }
}

function renderCardHeader(a, c, b, ext, expired) {
  const metaRow = el(a, "div", undefined, "meta-row");
  const metaLeft = el(metaRow, "div", undefined, "meta-left");
  el(metaLeft, "span", c.title, "work-title");
  el(metaLeft, "span", "v" + c.revision, "chip");
  if (c.created_at) el(metaLeft, "span", formatClock(c.created_at), "chip");

  const metaRight = el(metaRow, "div", undefined, "meta-right");
  // Strictly separate external_ref ("案件を開く") and target_ref ("反映先")
  if (ext) {
    const workLabel = ext.title || [ext.provider, ext.id].filter(Boolean).join(" ");
    const workUrl = safeUrl(ext.url);
    if (workLabel && workUrl) addExternalLink(metaRight, "案件: " + workLabel, workUrl, "chip");
    else if (workLabel) el(metaRight, "span", "案件: " + workLabel, "chip");
  }
  if (b.target_ref) {
    const targetLabel =
      b.target_ref.label || [b.target_ref.provider, b.target_ref.id].filter(Boolean).join(" ");
    const targetUrl = safeUrl(b.target_ref.url);
    if (targetLabel && targetUrl)
      addExternalLink(metaRight, "反映先: " + targetLabel, targetUrl, "chip chip-dest");
    else if (targetLabel) el(metaRight, "span", "反映先: " + targetLabel, "chip chip-dest");
  }

  if (b.expires_at) {
    el(
      metaRight,
      "span",
      (expired ? "期限経過 " : "判断期限 ") + formatClock(b.expires_at),
      expired ? "chip chip-danger" : "chip chip-warn",
    );
  }
  if (b.presentation_mode === "evidence_first") el(metaRight, "span", "前提変化あり", "chip chip-warn");
}

function render() {
  const main = $("main"),
    nav = $("nav");
  main.replaceChildren();
  nav.replaceChildren();
  groups.forEach((label, i) => {
    const btn = el(nav, "button", label + " " + items.filter((c) => group(c) === i).length);
    btn.type = "button";
    btn.setAttribute("aria-pressed", String(i === view));
    btn.onclick = () => {
      view = i;
      render();
    };
  });

  const visible = items.filter((c) => group(c) === view);
  if (!visible.length) {
    el(main, "p", "該当するカードはありません。", "empty-state");
    return;
  }

  for (const c of visible) {
    const b = parseJson(c.body) || {},
      ext = parseJson(c.external_ref),
      mem = parseJson(c.confirmed_state),
      a = el(main, "article");

    const expMs = b.expires_at ? Date.parse(b.expires_at) : Number.NaN;
    const expired = !Number.isNaN(expMs) && expMs <= Date.now();
    const stalePending = isStalePending(c);
    const evidenceFirst = b.presentation_mode === "evidence_first";
    const options = b.options || [];
    const dupOptionIds = options.length !== new Set(options.map((o) => o.id)).size;

    // 1. Meta row
    renderCardHeader(a, c, b, ext, expired);

    // 2. Confirmed secondary memory strip
    if (mem?.current_goal?.text || mem?.standing_constraints?.length) {
      const strip = el(a, "div", undefined, "memory-strip");
      if (mem.current_goal?.text) {
        el(strip, "strong", "確定方針");
        strip.append(mem.current_goal.text);
      }
      if (mem.standing_constraints?.length) {
        if (mem.current_goal?.text) strip.append("　／　");
        el(strip, "strong", "継続制約");
        strip.append(mem.standing_constraints.map((x) => x.text).join("、"));
      }
    }

    // 3. evidence_first: show primary facts & diffs BEFORE question and proposal
    if (evidenceFirst) renderProvenance(a, b, true);

    // 4. Question & Proposal Summary
    el(a, "h2", b.question);
    if (b.proposal_summary) {
      const prop = el(a, "div", undefined, "proposal-box");
      el(prop, "strong", "推奨方針：");
      prop.append(b.proposal_summary);
    }

    // 5. Status banners & prior decision context
    const sameRevDefer =
      view === 1 && c.action_type === "defer_to_pc" && c.decision_revision === c.revision;
    const revisedPrior =
      view <= 1 &&
      c.decision_revision != null &&
      c.decision_revision !== c.revision &&
      (c.instruction || c.selected_option_id);

    if (stalePending) {
      el(
        a,
        "div",
        "案件版が更新されたため失効（エージェントには届きません・差し替え不可）",
        "status-banner danger",
      );
    } else if (c.delivery_status && view >= 2) {
      const bannerInfo = {
        pending_pickup: ["回答保存済み・エージェント受領待ち（閉じてOK／今なら差し替え可）", "status-banner ok"],
        leased: ["エージェントが受領し作業中", "status-banner ok"],
        needs_reconciliation: ["要照合・安全のため自動再実行を停止中", "status-banner danger"],
        failed: ["実行に失敗しました", "status-banner danger"],
        completed: ["エージェントの作業結果が届いています", "status-banner ok"],
      }[c.delivery_status];
      if (bannerInfo) el(a, "div", bannerInfo[0], bannerInfo[1]);
    }

    if (sameRevDefer && (c.selected_option_id || c.instruction)) {
      const chosen = options.find((o) => o.id === c.selected_option_id);
      const parts = ["PC確認に保留中"];
      if (chosen) parts.push("仮選択: " + chosen.label);
      if (c.instruction) parts.push("メモ: " + c.instruction);
      el(a, "div", parts.join("　/　"), "decision-summary");
    } else if (revisedPrior) {
      const chosen = options.find((o) => o.id === c.selected_option_id);
      const parts = ["改訂前の保留・回答メモ（参考のみ・自動適用しません）"];
      if (chosen) parts.push("当時の選択: " + chosen.label);
      if (c.instruction) parts.push("当時のメモ: " + c.instruction);
      el(a, "div", parts.join("　/　"), "prior-ref");
    }

    if (view >= 2 && (c.selected_option_id || c.instruction || c.action_type)) {
      const sum = el(a, "div", undefined, "decision-summary");
      const chosen = options.find((o) => o.id === c.selected_option_id);
      const actLabels = {
        proceed: "進める",
        steer: "指示を添えて進める",
        defer_to_pc: "PCで確認",
        mute: "静観",
        resolve_elsewhere: "別経路で完了",
        cancel: "取り消し",
      };
      const parts = [];
      if (c.action_type) parts.push("判断: " + (actLabels[c.action_type] || c.action_type));
      if (chosen) parts.push("選択: " + chosen.label);
      if (c.instruction) parts.push("指示: " + c.instruction);
      if (c.scope === "work_wide") parts.push("案件方針へ反映");
      sum.textContent = parts.join("　/　");
    }
    if (view >= 2 && c.ack_summary) el(a, "div", "受領復唱：" + c.ack_summary, "extra-note");
    if (view >= 3) renderExecutionResult(a, c);

    const editable = !stalePending && (view <= 1 || c.delivery_status === "pending_pickup");
    if (!editable) {
      if (!evidenceFirst) renderProvenance(a, b, false);
      continue;
    }

    if (expired) {
      el(
        a,
        "div",
        "判断期限を過ぎているため実行できません。最新状況で改訂するか、取り消してください。",
        "status-banner danger",
      );
    }
    if (dupOptionIds) {
      el(
        a,
        "div",
        "選択肢IDが重複しているため安全のため実行を停止しています。カードの改訂が必要です。",
        "status-banner danger",
      );
    }

    // 6. Options (restore exact saved choice on replace / same-rev defer; preselect recommended on fresh cue)
    const recommended = options.find((o) => o.is_recommended);
    let choice =
      view === 2
        ? (c.selected_option_id ?? undefined)
        : sameRevDefer
          ? (c.selected_option_id ?? undefined)
          : (recommended?.id ?? (options.length === 1 ? options[0].id : undefined));

    const optButtons = [];
    if (options.length) {
      el(a, "div", "選択肢（押すと下の実行ボタンに反映・再タップで解除）", "section-label");
      const list = el(a, "div", undefined, "options-list");
      for (const o of options) {
        const btn = el(list, "button", undefined, "opt-card");
        btn.type = "button";
        btn.dataset.optionId = o.id;
        const head = el(btn, "div", undefined, "opt-head");
        const title = el(head, "span", undefined, "opt-title");
        const radio = el(title, "span", "", "opt-radio");
        el(title, "span", o.label);
        if (o.is_recommended) el(head, "span", "推奨", "chip chip-ok");
        if (o.effect) el(btn, "div", "実行内容：" + o.effect, "opt-effect");
        if (o.draft_preview) el(btn, "div", o.draft_preview, "opt-preview");
        optButtons.push({ btn, opt: o, radio });
        btn.onclick = () => {
          choice = choice === o.id ? undefined : o.id;
          syncState();
        };
      }
    }

    // 7. Steering textarea + work_wide toggle with before/after preview
    const steerHead = el(a, "div", undefined, "steer-head");
    el(steerHead, "label", "軌道修正・条件を一言添える（任意・音声入力OK）", "steer-label");
    const modeChip = el(steerHead, "span", "", "chip");
    const note = el(a, "textarea");
    note.placeholder = "例：レビュー期限は金曜17時に前倒し／対象範囲は第2四半期のみに変更";
    if (view === 2 && c.instruction) note.value = c.instruction;
    else if (sameRevDefer && c.instruction) note.value = c.instruction;

    const wideLabel = el(a, "label", undefined, "wide-toggle");
    const wide = el(wideLabel, "input");
    wide.type = "checkbox";
    if (view === 2 && c.scope === "work_wide") wide.checked = true;
    wideLabel.append("案件の確定方針（current_goal）を上書き更新する");
    const widePreview = el(a, "div", undefined, "wide-preview");
    const wideBefore = el(widePreview, "div");
    const wideAfter = el(widePreview, "div");

    // 8. Execution Scope & Guardrail Box directly above primary CTA
    const scopeGrid = el(a, "div", undefined, "scope-grid");
    const execBox = el(scopeGrid, "div", undefined, "scope-exec");
    el(execBox, "div", "実行されること", "scope-title");
    const execList = el(execBox, "ul", undefined, "scope-list");

    const guardBox = el(scopeGrid, "div", undefined, "scope-guard");
    el(guardBox, "div", "触らない範囲（防波堤）", "scope-title");
    const guardList = el(guardBox, "ul", undefined, "scope-list");
    for (const s of b.will_not_touch || []) el(guardList, "li", s);

    const cardHint = el(a, "div", "", "card-hint");
    const primary = el(a, "button", "", "primary");
    primary.type = "button";

    const subRow = el(a, "div", undefined, "subactions");
    const secondarySpecs = [
      ["defer_to_pc", "PCで確認"],
      ["mute", "案件を静観"],
      ["resolve_elsewhere", "別経路で完了"],
      ["cancel", "取り消す"],
    ];
    const subButtons = secondarySpecs.map(([act, lbl]) => {
      const sb = el(subRow, "button", lbl);
      sb.type = "button";
      sb.dataset.action = act;
      sb.onclick = () => submit(act, false);
      return sb;
    });

    function selectedOpt() {
      return options.find((o) => o.id === choice);
    }

    function syncState() {
      cardHint.textContent = "";
      for (const { btn, opt, radio } of optButtons) {
        const active = choice === opt.id;
        btn.setAttribute("aria-pressed", String(active));
        radio.textContent = active ? "✓" : "";
      }
      const chosen = selectedOpt();
      execList.replaceChildren();
      if (chosen?.effect) el(execList, "li", chosen.effect);
      for (const s of b.will_change || []) {
        if (!chosen?.effect || s !== chosen.effect) el(execList, "li", s);
      }

      const text = note.value.trim();
      wideLabel.classList.toggle("active", wide.checked);
      widePreview.hidden = !wide.checked;
      if (wide.checked) {
        wideBefore.textContent = "現在：" + (mem?.current_goal?.text || "（未設定）");
        wideAfter.textContent = "更新後：" + (text || chosen?.label || "（選択肢または指示が必要）");
      }

      const prefix = view === 2 ? "回答を差し替え ・ " : "";
      if (expired) {
        modeChip.textContent = "期限経過のため実行停止";
        modeChip.className = "chip chip-danger";
        primary.textContent = "判断期限を経過しているため実行不可";
        primary.disabled = true;
      } else if (dupOptionIds) {
        modeChip.textContent = "カード不整合のため停止";
        modeChip.className = "chip chip-danger";
        primary.textContent = "選択肢ID重複のため実行不可";
        primary.disabled = true;
      } else if (text.length > 0) {
        modeChip.textContent = "指示付きで実行（軌道修正）";
        modeChip.className = "chip chip-warn";
        primary.textContent =
          prefix + (chosen ? "「" + chosen.label + "」＋指示で進める" : "指示を添えて進める");
        primary.disabled = false;
      } else {
        modeChip.textContent = chosen ? "選択案で実行" : "このまま実行";
        modeChip.className = "chip chip-ok";
        if (chosen) {
          const verb = chosen.action_verb ? "で" + chosen.action_verb : "で進める";
          primary.textContent = prefix + "「" + chosen.label + "」" + verb;
        } else {
          primary.textContent = prefix + "この内容で進める";
        }
        primary.disabled = false;
      }
    }

    wide.onchange = syncState;
    note.oninput = syncState;
    syncState();

    let previous = "",
      idemKey = "";
    async function submit(actionType, willExec) {
      const text = note.value.trim();
      if (willExec && (expired || dupOptionIds)) return;
      if (willExec && options.length && !choice && !text) {
        cardHint.textContent = "選択肢を選ぶか、一言指示を入力してください。";
        return;
      }
      if (willExec && wide.checked && !choice && !text) {
        cardHint.textContent = "案件方針に反映するには、選択肢を選ぶか一言入力してください。";
        return;
      }
      primary.disabled = true;
      for (const sb of subButtons) sb.disabled = true;
      const payload = {
        work_id: c.work_id,
        cue_id: c.cue_id,
        revision: c.revision,
        confirmed_state_version: c.confirmed_state_version,
        action_type: actionType,
        execute: willExec,
        selected_option_id: willExec || actionType === "defer_to_pc" ? choice : undefined,
        instruction: text || undefined,
        scope: willExec && wide.checked ? "work_wide" : "one_off",
        replace_decision_id: view === 2 ? c.decision_id : undefined,
      };
      const serialized = JSON.stringify(payload);
      if (previous !== serialized) {
        idemKey = crypto.randomUUID();
        previous = serialized;
      }
      try {
        const result = await api({ ...payload, idempotency_key: idemKey });
        view =
          result.delivery_status === "pending_pickup"
            ? 2
            : actionType === "defer_to_pc"
              ? 1
              : 4;
        await load();
      } catch (e) {
        showError(e, true);
        syncState();
        for (const sb of subButtons) sb.disabled = false;
      }
    }

    primary.onclick = () => {
      const hasNote = note.value.trim().length > 0;
      submit(hasNote ? "steer" : "proceed", true);
    };

    if (!evidenceFirst) renderProvenance(a, b, false);
  }
}

if (!access)
  $("#login").onsubmit = (e) => {
    e.preventDefault();
    pin = $("#pin").value;
    load();
  };
$("#refresh").onclick = () => (access || pin) && load();
if (access) load();
`;
