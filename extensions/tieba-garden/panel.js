(() => {
  "use strict";

  const el = id => document.getElementById(id);
  const invoke = (command, args = {}) => window.CyrenePanel.invoke("forum", command, args);
  const sectionIds = ["browse", "journal", "expressions", "settings"];
  const pageSize = { visits: 6, readings: 6, samples: 12 };
  const shown = { ...pageSize };
  const visitStatus = {
    complete: "已完成", partial: "部分完成", empty: "没有新帖",
    failed: "本轮中断", cancelled: "已取消", running: "进行中",
  };
  const replyOutcomes = {
    published: "回复已发布。",
    accepted: "贴吧已接收回复，公开显示状态待确认。",
    rejected: "贴吧未接受回复。",
    unknown: "发送结果未确认，请到原帖核对是否已发布。",
  };

  let state;
  let profileCatalog = { available: false, profiles: [] };
  let activeSection = "browse";
  let actionBusy = false;
  let readRequest;
  let importSource;
  let refreshPromise;
  let discovery;
  let pendingForget;
  let settingsDirty = false;
  let previousStatus;
  let highlightTid;
  let detailRequest;
  let activeReply;
  const threadReplies = new Map();
  const signatures = new Map();

  function h(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function btn(text, handler, className = "") {
    const button = h("button", className, text);
    button.type = "button";
    button.addEventListener("click", handler);
    return button;
  }

  function busyButton(text, handler, className = "") {
    const button = btn(text, handler, className);
    button.dataset.requiresIdle = "";
    button.disabled = actionBusy || Boolean(state?.busy);
    return button;
  }

  function threadUrl(value) {
    try {
      const url = new URL(value, "https://tieba.baidu.com");
      const isThread = /^\/p\/\d{1,20}\/?$/.test(url.pathname);
      if (url.origin === "https://tieba.baidu.com" && isThread && !url.username && !url.password) return url.href;
    } catch {}
    return "";
  }

  function sourceLink(value, text) {
    const url = value && threadUrl(value);
    return url ? externalLink(url, text) : null;
  }

  function externalLink(url, text) {
    const a = h("a", "action-link", text);
    a.href = url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }

  function rowActions(parent, ...children) {
    const actions = h("div", "actions");
    actions.append(...children.filter(Boolean));
    if (actions.childNodes.length) parent.append(actions);
  }

  function barLabel(bar) {
    return bar.endsWith("吧") ? bar : bar + "吧";
  }

  function localTime(value) {
    if (typeof value !== "number" || !(value > 0)) return "";
    return new Intl.DateTimeFormat("zh-CN", {
      month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
    }).format(value);
  }

  function notice(message, error = false) {
    el("notice").textContent = message ?? "";
    el("notice").dataset.level = error ? "error" : "info";
  }

  function go(section, focus = true) {
    if (!sectionIds.includes(section)) return;
    if (activeSection === "settings" && section !== "settings") el("auth-cookie").value = "";
    activeSection = section;
    for (const button of document.querySelectorAll("[data-section]")) {
      if (button.dataset.section === section) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    }
    for (const id of sectionIds) el(id).hidden = id !== section;
    if (focus) el(section + "-heading").focus({ preventScroll: true });
    updateControls();
  }

  function configsFrom(s) {
    const config = s?.config ?? {};
    return { ...config, bars: config.bars ?? (config.bar ? [config.bar] : []) };
  }

  function showSettings(config) {
    showModelProfiles(config);
    if (!settingsDirty) {
      el("bars").value = config.bars.join("\n");
      el("visit-mode").value = config.visitMode === "random" ? "random" : "interest";
      el("learn").checked = Boolean(config.learn);
      el("replies").checked = Boolean(config.replies);
      el("allow-posting").checked = config.allowPosting === true;
      el("auto").checked = Boolean(config.auto);
      el("interval").value = config.intervalHours ?? 4;
      el("post-limit").value = config.postsPerVisit ?? 1;
    }
    const select = el("discover-bar");
    const previous = select.value;
    const key = JSON.stringify(config.bars);
    if (select.dataset.bars === key) return;
    select.dataset.bars = key;
    select.replaceChildren(...config.bars.map(bar => new Option(barLabel(bar), bar)));
    if (!config.bars.length) select.append(new Option("还没有常逛的吧", ""));
    if (config.bars.includes(previous)) select.value = previous;
    if (discovery?.bar !== select.value) {
      discovery = undefined;
      showDiscovery();
    }
  }

  function showModelProfiles(config) {
    const select = el("model-profile");
    const chosen = settingsDirty ? select.value : config.modelProfileId ?? "";
    const profiles = profileCatalog.available ? profileCatalog.profiles : [];
    const missing = Boolean(chosen) && !profiles.some(profile => profile.id === chosen);
    select.replaceChildren(new Option("跟随主模型", ""), ...profiles.map(profile =>
      new Option(`${profile.name}${profile.model ? " · " + profile.model : ""}${profile.isDefault ? "（主模型）" : ""}`, profile.id)));
    if (missing) {
      const unavailable = new Option("已不可用的模型档案（请重新选择）", chosen);
      unavailable.disabled = true;
      select.append(unavailable);
    }
    select.value = chosen;
    const error = missing ? "已选模型档案不可用，请重新选择或改为跟随主模型。" : "";
    select.setCustomValidity(error);
    el("model-profile-status").textContent = error || profileCatalog.error || (!profileCatalog.available ? "当前宿主仅支持跟随主模型。" : "");
    el("model-profile-status").dataset.level = error || profileCatalog.error ? "error" : "info";
  }

  function fill(id, items, empty, render, limit) {
    const visible = limit ? items.slice(0, limit) : items;
    const key = JSON.stringify([visible, empty]);
    if (signatures.get(id) !== key) {
      signatures.set(id, key);
      el(id).replaceChildren(...(visible.length ? visible.map(render) : [h("p", "empty", empty)]));
    }
    if (limit) el("more-" + id).hidden = items.length <= limit;
  }

  function showDiscovery() {
    const message = discovery
      ? discovery.empty ?? "这个吧暂时没有可读的帖子。"
      : configsFrom(state).bars.length ? "选择常逛的吧，查看候选帖子。" : "点「逛一逛」，让昔涟自己挑吧。";
    const readings = state?.history ?? (state?.reading ? [state.reading] : []);
    const displayed = (discovery?.rows ?? []).map(row => {
      const hasNote = readings.some(record => record.tid === row.id);
      return { ...row, read: row.read || hasNote, hasNote };
    });
    fill("threads", displayed, message, row => {
      const item = h("article", "entry");
      const header = h("div", "entry-head");
      header.append(h("h3", "", row.title));
      if (row.read) header.append(h("span", "chip", "已读"));
      item.append(header);
      if (row.replyCount != null) item.append(h("p", "meta", row.replyCount + " 条回复"));
      const url = row.url ?? "/p/" + row.id;
      const action = row.hasNote
        ? btn("查看手记", () => {
            highlightTid = row.id;
            render(state);
            go("journal");
          })
        : busyButton(row.read ? "再读这篇" : "读这篇", () => startRead({ url, title: row.title, bar: row.bar ?? discovery.bar }));
      rowActions(item, action, sourceLink(url, "打开原帖"));
      return item;
    });
    if (discovery?.empty && !el("threads").querySelector(".action-link")) {
      rowActions(el("threads"), externalLink("https://tieba.baidu.com/f?kw=" + encodeURIComponent(discovery.bar), "在浏览器打开这个吧"));
    }
  }

  async function showDetail(item, url, title) {
    const dialog = el("detail");
    const request = {};
    detailRequest = request;
    activeReply = undefined;
    el("reply-form").hidden = true;
    el("detail-title").textContent = title;
    const body = el("detail-body");
    body.replaceChildren(h("p", "muted", "正在读取楼层原文…"));
    dialog.showModal();
    el("detail-title").focus();
    let reading;
    try {
      reading = item.floors ? item : await invoke("detail", { tid: item.tid });
    } catch (error) {
      if (dialog.open && detailRequest === request) body.replaceChildren(h("p", "reason", error.message));
      return;
    }
    if (!dialog.open || detailRequest !== request) return;
    body.replaceChildren();
    rowActions(body, sourceLink(url, "打开原帖"));
    const floors = h("ol", "floor-list");
    reading.floors.forEach((floor, index) => {
      const row = h("li");
      const type = item.imported ? "导入摘录" : floor.reply ? "楼中楼" : "楼层";
      const label = [type, floor.page ? "第 " + floor.page + " 页" : "", floor.floor ? "第 " + floor.floor + " 楼" : !item.imported && !floor.reply ? String(index + 1) : ""].filter(Boolean).join(" · ");
      row.append(h("p", "meta", label), h("p", "", floor.body));
      if (floor.post && !item.imported) {
        const floorUrl = new URL(threadUrl(url));
        if (floor.page) {
          if (floor.page === 1) floorUrl.searchParams.delete("pn");
          else floorUrl.searchParams.set("pn", String(floor.page));
        }
        floorUrl.hash = "post_content_" + floor.post;
        const link = sourceLink(floorUrl.href, "查看来源楼层");
        if (link) row.append(link);
      }
      floors.append(row);
    });
    body.append(floors);
    const replyUrl = !reading.imported && reading.floors.length && threadUrl("/p/" + reading.tid);
    if (replyUrl) {
      if (!threadReplies.has(replyUrl)) threadReplies.set(replyUrl, { url: replyUrl, content: "" });
      activeReply = threadReplies.get(replyUrl);
      el("reply-content").value = activeReply.content;
      el("reply-form").hidden = false;
      showReplyFeedback(activeReply);
      updateControls();
    }
  }

  function showReplyFeedback(reply) {
    if (activeReply !== reply) return;
    const feedback = el("reply-feedback");
    feedback.replaceChildren();
    if (reply.message) feedback.append(h("span", "", reply.message));
    feedback.dataset.level = reply.error ? "error" : "info";
    if (reply.link) feedback.append(reply.link);
  }

  function setReplyFeedback(reply, message, error = false, link) {
    Object.assign(reply, { message, error, link });
    showReplyFeedback(reply);
  }

  function finishReply(reply, result) {
    const outcome = Object.hasOwn(replyOutcomes, result?.outcome) ? result.outcome : "unknown";
    reply.uncertain = outcome === "unknown";
    if (outcome === "published" || outcome === "accepted") {
      reply.content = "";
      if (activeReply === reply) el("reply-content").value = "";
    }
    const link = outcome === "published" ? sourceLink(result?.url, "查看回复") ?? sourceLink(reply.url, "打开原帖")
      : outcome === "rejected" ? null : sourceLink(reply.url, "打开原帖");
    const message = outcome === "unknown" ? replyOutcomes.unknown : result?.message || replyOutcomes[outcome];
    setReplyFeedback(reply, message, outcome === "rejected" || reply.uncertain, link);
  }

  function readingEntry(item) {
    const row = h("article", "entry");
    const header = h("div", "entry-head");
    const title = item.title || "帖子 " + item.tid;
    header.append(h("h3", "", title));
    if (item.imported) header.append(h("span", "chip", "楼层摘录"));
    const floorCount = item.floorCount ?? item.floors?.length ?? 0;
    row.append(header, h("p", "meta", [
      item.bar ? barLabel(item.bar) : "",
      localTime(item.at),
      floorCount ? floorCount + " 段原文" : "",
    ].filter(Boolean).join(" · ")));
    const analysisMessages = {
      pending: "楼层已保存，正在整理手记。",
      failed: "楼层已保存，手记整理未完成。",
      unavailable: "楼层已保存，配置默认模型后可以整理手记。",
      skipped: "楼层已保存，这篇没有生成手记。",
    };
    const message = item.summary || analysisMessages[item.analysisStatus] || "展开楼层原文回看这篇帖子。";
    row.append(h("p", item.summary ? "note" : "muted", message));
    if (item.analysisError) row.append(h("p", "reason", item.analysisError));
    if (item.replyStatus) row.append(h("p", "meta", item.replyStatus));
    if (item.evidence?.length) {
      const excerpt = h("details", "fold");
      excerpt.append(h("summary", "", "手记里的原文"));
      const list = h("ul", "excerpt-list");
      for (const { quote, source } of item.evidence) {
        const line = h("li", "", "「" + quote + "」");
        const link = sourceLink(source, "查看出处");
        if (link) line.append(link);
        list.append(line);
      }
      excerpt.append(list);
      row.append(excerpt);
    }
    const expressions = (state.samples ?? []).filter(sample => item.sampleIds?.includes(sample.id));
    if (expressions.length) row.append(h("p", "meta", "记下的表达　" + expressions.map(sample => "「" + sample.quote + "」").join("、")));
    const needsAnalysis = ["failed", "unavailable"].includes(item.analysisStatus);
    const url = item.url ?? "/p/" + item.tid;
    rowActions(row,
      floorCount ? btn("看楼层原文", () => showDetail(item, url, title)) : null,
      sourceLink(url, "打开原帖"),
      needsAnalysis ? busyButton("重新整理手记", () => act("analyze", { tid: item.tid, background: true }, "正在提交手记整理…")) : null,
    );
    return row;
  }

  function visitEntry(visit) {
    const row = h("article", "entry");
    const header = h("div", "entry-head");
    const mode = visit.mode === "random" ? "纯随机" : visit.mode === "target" ? "指定吧" : "";
    const title = [localTime(visit.at), visit.trigger === "auto" ? "自动巡游" : "手动巡游", mode].filter(Boolean).join(" · ");
    const statusLabel = visit.status === "empty" && visit.mode === "random" && !visit.chosenBar
      ? "没有候选吧" : visitStatus[visit.status] ?? visit.status;
    header.append(h("h3", "", title), h("span", "chip" + (["failed", "partial"].includes(visit.status) ? " alert" : ""), statusLabel));
    const bars = (visit.bars ?? []).map(barLabel).join("、");
    row.append(header, h("p", "meta", [
      bars, "看到 " + (visit.discovered ?? 0) + " 帖",
      "读了 " + (visit.read?.length ?? 0) + " 篇",
      visit.skipped ? "跳过 " + visit.skipped + " 篇" : "",
    ].filter(Boolean).join(" · ")));
    if (visit.chosenBar) {
      const choice = [(visit.mode === "random" ? "随机抽到 " : "昔涟想逛 ") + barLabel(visit.chosenBar), visit.choiceReason].filter(Boolean).join(" · ");
      row.append(h("p", "muted", choice));
    }
    if (visit.publicDirectory) {
      const { pagesRead, candidateCount } = visit.publicDirectory;
      row.append(h("p", "muted", `公开分类目录读到 ${pagesRead} 页 · ${candidateCount} 个候选吧`));
    }
    for (const error of visit.errors ?? []) row.append(h("p", "reason", error));
    const stored = state.history ?? (state.reading ? [state.reading] : []);
    const firstReading = visit.read?.find(id => stored.some(item => item.tid === id));
    if (firstReading) {
      rowActions(row, btn("查看本轮手记", () => {
        highlightTid = firstReading;
        render(state);
        go("journal");
      }));
    }
    return row;
  }

  function sampleEntry(sample) {
    const card = h("article", "sample");
    card.append(h("h3", "quote", "「" + sample.quote + "」"), h("p", "", sample.scene));
    const reading = sample.reading;
    if (reading) {
      card.append(h("p", "meta", reading.use === "transfer" ? "可借鉴接法" : reading.use === "local" ? "只在原帖理解" : "还拿不准，暂不模仿"));
      if (reading.tone) card.append(h("p", "", "听到的语气　「" + reading.signal + "」" + reading.tone));
      if (reading.meme) card.append(h("p", "", "可能的梗　" + reading.meme));
      if (reading.alternative) card.append(h("p", "muted", "另一种读法　" + reading.alternative));
      if (Number.isInteger(reading.contrastTurn)) card.append(h("p", "meta", "对照了同一段上文的另一条回应"));
    }
    if (sample.lesson && (!reading || reading.use === "transfer")) {
      card.append(h("p", "meta", sample.lesson.relation === "floor_reply" ? "楼中楼对话" : "回应一楼"),
        h("p", "", "对方在说什么　" + sample.lesson.occasion),
        h("p", "", "可以学的接法　" + sample.lesson.move),
        h("p", "muted", "先别这样接　" + sample.lesson.avoid));
    } else if (!reading && sample.delivery) card.append(h("p", "muted", sample.delivery));
    card.append(h("p", "meta", [sample.bar ? barLabel(sample.bar) : "", localTime(sample.at)].filter(Boolean).join(" · ")));
    rowActions(card, sourceLink(sample.source, "查看出处"), busyButton("忘记", () => {
      pendingForget = sample.id;
      el("forget-quote").textContent = "「" + sample.quote + "」";
      el("forget-dialog").returnValue = "cancel";
      el("forget-dialog").showModal();
      el("forget-dialog").querySelector('[value="cancel"]').focus();
    }, "danger"));
    return card;
  }

  function updateControls() {
    const config = configsFrom(state);
    const busy = actionBusy || Boolean(state?.busy);
    el("garden").setAttribute("aria-busy", String(!state || busy));
    el("refresh").disabled = actionBusy;
    el("visit").textContent = state?.busy ? "正在处理…" : "逛一逛";
    el("visit").disabled = !state || busy;
    el("discover-bar").disabled = !config.bars.length;
    el("discover").disabled = !state || busy || !config.bars.length;
    el("save").disabled = !state || busy;
    el("model-profile").disabled = !state || busy || !profileCatalog.available;
    el("read").disabled = !state || busy;
    const canEditAuth = state?.auth?.available && !busy;
    el("auth-cookie").disabled = !state?.auth?.available || actionBusy;
    el("auth-save").disabled = !canEditAuth || !el("auth-cookie").value.trim();
    el("auth-check").disabled = !canEditAuth || !state.auth.hasCookie;
    el("auth-clear").disabled = !canEditAuth || !state.auth.hasCookie;
    for (const button of document.querySelectorAll("[data-requires-idle]")) button.disabled = busy;
    const learning = state?.historyLearning;
    el("history-learning-start").disabled = !state || busy || !config.learn;
    el("history-learning-cancel").hidden = learning?.status !== "running";
    el("history-learning-cancel").disabled = actionBusy || learning?.status !== "running";
    if (activeReply) {
      const length = Array.from(activeReply.content.trim()).length;
      const postingEnabled = config.allowPosting === true;
      const signedIn = Boolean(state.auth?.hasCookie);
      el("reply-content").readOnly = busy || Boolean(activeReply.uncertain);
      el("reply-draft").disabled = busy || Boolean(activeReply.uncertain);
      el("reply-send").disabled = busy || !postingEnabled || !signedIn || activeReply.uncertain || length < 4 || length > 400;
      el("reply-help").textContent = length > 400 ? "请将回复缩短到 400 字以内。"
        : !postingEnabled ? "在巡游设置中允许发布回复后即可发送。"
        : signedIn ? "" : "保存贴吧 Cookie 后即可发送。";
    }
  }

  function showAuth(auth) {
    const check = auth?.hasCookie ? auth.check : undefined;
    el("auth-state").textContent = !auth?.available ? "凭据存储不可用" : auth.hasCookie ? "已保存 Cookie" : "公开访问";
    el("auth-form").hidden = !auth?.available;
    const result = el("auth-result");
    result.dataset.level = check && check.status !== "accessible" ? "error" : "info";
    result.textContent = check
      ? [localTime(check.at), check.bar ? barLabel(check.bar) : "", check.message].filter(Boolean).join(" · ")
      : auth?.hasCookie ? "检查连接可确认当前能否读取贴吧页面。" : "";
  }

  function authNotice(message, error = false) {
    const node = el("auth-message");
    node.dataset.level = error ? "error" : "info";
    node.textContent = message;
  }

  function render(next) {
    state = next;
    const config = configsFrom(next);
    const readings = next.history ?? (next.reading ? [next.reading] : []);
    const samples = next.samples ?? [];
    const learning = next.historyLearning;
    const progress = el("history-learning-progress");
    progress.hidden = !learning || learning.status === "idle";
    progress.max = Math.max(1, learning?.total ?? 0);
    progress.value = learning?.processed ?? 0;
    const learningLabels = { running: "正在补学", complete: "补学完成", cancelled: "已停止，可继续", interrupted: "上次中断，可继续", partial: "部分未完成，可重试", failed: "补学未完成，可重试" };
    el("history-learning-status").textContent = learningLabels[learning?.status]
      ? `${learningLabels[learning.status]} · ${learning.processed}/${learning.total} 条历史 · 整理表达 ${learning.learned} 条 · 跳过 ${learning.skipped} · 失败 ${learning.failed}${learning.current ? " · " + learning.current : ""}${learning.reason === "model_failures" ? " · 连续失败已暂停，请检查模型配置后继续" : ""}`
      : config.learn ? "可为已有历史补全表达、场景和接法。" : "先在巡游设置中开启表达学习。";
    el("read-count").textContent = readings.length;
    el("sample-count").textContent = samples.length;
    el("schedule-summary").textContent = !config.auto ? "未开启" : localTime(next.nextVisitAt) || "等待巡游";
    el("learning-help").textContent = config.learn
      ? "昔涟会从这些收藏里学怎么接话，在私聊里用自己的话表达。"
      : "学习已关闭。之前的收藏仍可回看。";
    showSettings(config);
    showAuth(next.auth);
    showDiscovery();
    fill("visits", next.visits ?? [], "点击「逛一逛」，就会在这里留下巡游记录。", visitEntry, shown.visits);
    const ordered = highlightTid
      ? [...readings.filter(item => item.tid === highlightTid), ...readings.filter(item => item.tid !== highlightTid)]
      : readings;
    const sampleKey = JSON.stringify(samples.map(row => row.id));
    if (el("readings").dataset.samples !== sampleKey) {
      el("readings").dataset.samples = sampleKey;
      signatures.delete("readings");
    }
    fill("readings", ordered, "读完第一篇帖子后，就能在这里看到楼层与手记。", readingEntry, shown.readings);
    fill("samples", samples, "读到适合留存的用法后，它的原话、适用场景和出处会出现在这里。", sampleEntry, shown.samples);
    if (next.status !== previousStatus) {
      previousStatus = next.status;
      if (next.status) notice(next.status, /失败|中断|安全验证/.test(next.status));
    }
    if (readRequest && !next.busy) {
      const request = readRequest;
      readRequest = undefined;
      const saved = readings.find(item => item.tid === request.id);
      if (saved && /^(已读|楼层已保存) · /.test(next.status ?? "")) {
        highlightTid = request.id;
        render(next);
        if (activeSection === "browse") go("journal");
      } else if (next.status) {
        showReadError(next.status, request);
        if (activeSection === "browse") el("read-error").scrollIntoView({ block: "nearest" });
      }
    }
    updateControls();
  }

  async function refresh(manual = false) {
    if (refreshPromise) return refreshPromise;
    if (actionBusy) return;
    refreshPromise = (async () => {
      try {
        const [next, profiles] = await Promise.all([
          invoke("state", { compact: true }),
          invoke("model-profiles").catch(() => ({ available: false, profiles: [], error: "暂时无法读取模型档案，请刷新后重试。" })),
        ]);
        profileCatalog = { available: profiles?.available === true, profiles: Array.isArray(profiles?.profiles) ? profiles.profiles : [],
          ...(profiles?.error ? { error: profiles.error } : {}) };
        render(next);
        if (manual && !state.busy) notice(state.status || "已刷新");
      } catch (error) {
        if (manual || !state) notice("无法读取贴吧面板。请确认插件已开启后再刷新。 " + error.message, true);
      } finally {
        refreshPromise = undefined;
        updateControls();
      }
    })();
    return refreshPromise;
  }

  async function act(command, args, waiting, onResult = render, feedback = notice, compact = true) {
    if (actionBusy) return false;
    actionBusy = true;
    updateControls();
    try {
      feedback(waiting);
      if (refreshPromise) await refreshPromise;
      const result = await invoke(command, compact ? { ...args, compact: true } : args);
      onResult(result);
      return true;
    } catch (error) {
      feedback(error.message, true);
      return false;
    } finally {
      actionBusy = false;
      updateControls();
    }
  }

  function showReadError(message, request) {
    const { url } = request;
    el("read-error").hidden = false;
    el("read-error-text").textContent = message;
    const recovery = el("read-recovery");
    recovery.replaceChildren();
    const original = sourceLink(url, "打开原帖");
    if (original) recovery.append(original);
    recovery.append(btn("改为导入摘录", () => {
      importSource = request;
      el("thread-url").value = url;
      el("import").open = true;
      el("excerpt").focus();
    }));
  }

  async function startRead({ url, title, bar, excerpt }) {
    const normalized = threadUrl(url);
    if (!normalized) {
      notice("请输入有效的贴吧帖子链接。", true);
      el("thread-url").focus();
      return;
    }
    const id = new URL(normalized).pathname.split("/")[2];
    const request = { id, url: normalized, title, bar };
    el("read-error").hidden = true;
    const ok = await act("read", { url: normalized, title, bar, excerpt, background: true }, "正在提交读帖任务…", next => {
      readRequest = request;
      render(next);
    });
    if (!ok && el("notice").dataset.level === "error") showReadError(el("notice").textContent, request);
  }

  el("read-form").addEventListener("submit", event => {
    event.preventDefault();
    const url = el("thread-url").value.trim();
    const source = importSource?.url === threadUrl(url) ? importSource : undefined;
    startRead({ url, title: source?.title, bar: source?.bar, excerpt: el("excerpt").value.trim() });
  });
  el("settings-form").addEventListener("input", () => {
    settingsDirty = true;
    el("bars").setCustomValidity("");
    el("settings-message").textContent = "";
    showModelProfiles(configsFrom(state));
  });
  el("settings-form").addEventListener("submit", event => {
    event.preventDefault();
    const input = el("bars");
    const bars = [...new Set(input.value.split(/[\r\n,，、]+/u).map(bar => bar.trim()).filter(Boolean))];
    if (bars.length > 8 || bars.some(bar => bar.length > 50)) {
      input.setCustomValidity("最多填写 8 个吧名，单个吧名最多 50 字。");
      input.reportValidity();
      return;
    }
    if (!el("model-profile").checkValidity()) { el("model-profile").reportValidity(); return; }
    act("save", {
      bar: bars[0] ?? "",
      bars,
      modelProfileId: el("model-profile").value,
      visitMode: el("visit-mode").value,
      replies: el("replies").checked,
      allowPosting: el("allow-posting").checked,
      auto: el("auto").checked,
      learn: el("learn").checked,
      intervalHours: el("interval").valueAsNumber,
      postsPerVisit: el("post-limit").valueAsNumber,
    }, "正在保存巡游设置…", next => {
      settingsDirty = false;
      render(next);
      notice("巡游设置已保存");
      el("settings-message").textContent = "设置已保存";
    });
  });
  el("auth-cookie").addEventListener("input", updateControls);
  el("auth-form").addEventListener("submit", event => {
    event.preventDefault();
    const input = el("auth-cookie");
    const cookie = input.value.trim();
    if (!cookie || actionBusy || state?.busy) return;
    input.value = "";
    void act("auth-save", { cookie }, "正在保存 Cookie…", next => {
      render(next);
      authNotice("Cookie 已保存，可以检查连接。");
    }, (message, error) => authNotice(error ? "保存失败，请核对 Cookie 请求头后重新粘贴。" : message, error));
  });
  el("auth-check").addEventListener("click", () => {
    void act("auth-check", { bar: el("discover-bar").value || undefined }, "正在检查页面能否读取…", next => {
      render(next);
      authNotice("");
    }, authNotice);
  });
  el("auth-clear").addEventListener("click", () => {
    void act("auth-clear", {}, "正在清除已保存的 Cookie…", next => {
      el("auth-cookie").value = "";
      render(next);
      authNotice("已恢复公开访问。");
    }, authNotice);
  });
  window.addEventListener("pagehide", () => { el("auth-cookie").value = ""; });
  el("discover-bar").addEventListener("change", () => {
    discovery = undefined;
    showDiscovery();
  });
  el("discover").addEventListener("click", () => {
    const bar = el("discover-bar").value;
    void act("discover", { bar }, "正在读取帖子列表…", rows => {
      if (el("discover-bar").value !== bar) return;
      discovery = { bar, rows };
      showDiscovery();
      notice(rows.length ? "" : "这个吧暂时没有可读的帖子。");
    }).then(ok => {
      if (ok || el("discover-bar").value !== bar) return;
      discovery = { bar, empty: "可以打开这个吧，找到想读的帖子后导入楼层摘录。" };
      showDiscovery();
    });
  });
  el("refresh").addEventListener("click", () => refresh(true));
  el("visit").addEventListener("click", () => {
    go("browse");
    void act("visit", { background: true }, "正在开始巡游…");
  });
  el("detail-close").addEventListener("click", () => el("detail").close());
  el("detail").addEventListener("close", () => {
    if (!el("detail").open) activeReply = undefined;
  });
  el("reply-content").addEventListener("input", event => {
    if (!activeReply) return;
    activeReply.content = event.target.value;
    updateControls();
  });
  el("reply-draft").addEventListener("click", () => {
    const reply = activeReply;
    if (!reply || el("reply-draft").disabled) return;
    void act("draft-reply", { url: reply.url }, "昔涟正在拟稿…", result => {
      if (typeof result?.content !== "string") throw new Error("昔涟未返回回复草稿。");
      reply.content = result.content;
      if (activeReply === reply) {
        const field = el("reply-content");
        field.value = reply.content;
        field.focus();
      }
      setReplyFeedback(reply, "草稿已填入，修改后可发送。");
    }, (message, error) => setReplyFeedback(reply, message, error), false);
  });
  el("reply-form").addEventListener("submit", event => {
    event.preventDefault();
    const reply = activeReply;
    if (!reply || el("reply-send").disabled) return;
    void act("post-reply", { url: reply.url, content: reply.content.trim() }, "正在发送回复…",
      result => finishReply(reply, result),
      (message, error) => error ? finishReply(reply, { outcome: "unknown" }) : setReplyFeedback(reply, message),
      false);
  });
  el("forget-dialog").addEventListener("close", event => {
    if (event.target.returnValue === "forget" && pendingForget) {
      act("forget", { id: pendingForget }, "正在移除表达…", next => {
        render(next);
        notice("已从表达收藏移除");
      });
    }
    pendingForget = undefined;
  });
  for (const button of document.querySelectorAll("[data-section], [data-go]")) {
    button.addEventListener("click", () => {
      const dest = button.dataset.section ?? button.dataset.go;
      if (dest === "journal" && state) {
        highlightTid = undefined;
        render(state);
      }
      go(dest);
    });
  }
  for (const [id, count] of Object.entries(pageSize)) {
    el("more-" + id).addEventListener("click", () => {
      shown[id] += count;
      render(state);
    });
  }
  el("history-learning-start").addEventListener("click", () => {
    if (!el("history-learning-start").disabled) void act("learn-history", { background: true }, "开始从历史记录补学表达…");
  });
  el("history-learning-cancel").addEventListener("click", () => {
    if (!el("history-learning-cancel").disabled) void act("cancel-history-learning", {}, "正在停止补学，已完成进度会保留…");
  });

  const fallback = window.matchMedia("(prefers-color-scheme: dark)");
  document.documentElement.dataset.theme = fallback.matches ? "dark" : "light";
  window.CyrenePanel.onTheme?.(theme => {
    document.documentElement.dataset.theme = /dark|charcoal|night/i.test(theme.name || "") ? "dark" : "light";
  });
  showDiscovery();
  refresh(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refresh();
  });
  window.setInterval(() => {
    if (!document.hidden) refresh();
  }, 2500);
})();
