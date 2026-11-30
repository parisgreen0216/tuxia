const api = window.tuxiaDesktop;

export function createInspectorUI({ readerUI, comicUI }) {
  const el = (id) => document.getElementById(id);
  let overview = null;
  let chapter = null;
  let detail = null;
  let source = null;
  let requestSerial = 0;
  let previewCandidate = 0;
  let variantData = { variants: [], active: {} };
  let onlinePreviewToken = null;
  let onlineTaskId = null;
  const shownOnlinePages = new Set();
  const onlineLatest = document.createElement("div");
  onlineLatest.className = "comic-live-latest";
  el("inspectorOnlineControls").append(onlineLatest);
  const selectedOrders = new Set();
  let batchTimer = null;
  let onlineTimer = null;
  let lastBatch = null;
  let lastBatchSignature = null;
  const selectedPartialPages = new Set();
  let chapterSerial = 0;
  let previewState = null;

  function check(result) {
    if (result?.ok === false) throw new Error(result.error?.message || "缺页检查失败");
    return result;
  }
  function status(message) { el("inspectorStatus").textContent = message; }
  async function showOnlineSaved(id, page, chapterName) {
    const key = `${id}:${page.number}`;
    if (shownOnlinePages.has(key)) return;
    shownOnlinePages.add(key);
    try {
      const result = check(await api.getOnlineChapterThumbnail(id, page.number));
      if (onlineTaskId !== id) return;
      const button = document.createElement("button"); button.type = "button";
      const image = document.createElement("img"); image.src = result.imageUrl; image.alt = page.filename;
      button.append(image, document.createTextNode(page.filename));
      button.addEventListener("click", async () => {
        const dialog = el("comicImageDialog");
        el("comicImageCaption").textContent = `${chapterName} · ${page.filename}`;
        el("comicImageLarge").src = result.imageUrl;
        dialog.classList.remove("hidden");
        try { const large = check(await api.getOnlineChapterThumbnail(id, page.number, "large")); el("comicImageLarge").src = large.imageUrl; }
        catch { /* Keep the saved small image if the file changes. */ }
      });
      onlineLatest.prepend(button);
      while (onlineLatest.children.length > 8) onlineLatest.lastChild.remove();
    } catch { shownOnlinePages.delete(key); }
  }
  function sourceName(value) {
    if (!value) return "替代来源";
    try { return new URL(value).hostname; } catch { return String(value).split(/[\\/]/).filter(Boolean).at(-1) || "替代来源"; }
  }
  function showActionResult(message) {
    const result = el("inspectorActionResult");
    result.textContent = message;
    result.classList.remove("hidden");
    result.scrollIntoView({ block: "nearest" });
  }
  async function pollOnline() {
    if (!onlineTaskId) return;
    try {
      const result = check(await api.getOnlineChapterVariant(onlineTaskId));
      const item = result.item;
      if (!item) return;
      el("inspectorOnlineProgress").textContent = `${item.title} · ${item.complete}/${item.count} 页 · ${item.status}${item.failed.length ? ` · 失败 ${item.failed.map((page) => page.number).join("、")}` : ""}${result.error ? ` · ${result.error}` : ""}`;
      for (const page of item.recent ?? []) await showOnlineSaved(item.id, page, item.title);
      el("inspectorOnlinePauseBtn").disabled = !result.active;
      el("inspectorOnlineResumeBtn").disabled = result.active || item.status === "complete";
      el("inspectorOnlineCancelBtn").disabled = !result.active;
      if (item.status === "complete" && chapter?.order === item.chapterOrder && !variantData.variants.some((variant) => variant.id === item.id)) {
        variantData = check(await api.getChapterVariants());
        renderOverview();
        await showChapter(item.chapterOrder);
        el("inspectorVariantStatus").textContent = `${item.count}页已校验完成，其中${item.transformed}页已还原画面。请核对后手动设为默认阅读版本。`;
      }
    } catch (error) { el("inspectorOnlineProgress").textContent = error.message; }
  }
  function clearDetail() {
    detail = null;
    previewState = null;
    el("inspectorCompare").replaceChildren();
    el("inspectorControls").classList.add("hidden");
  }
  function renderOverview() {
    const readable = overview.complete + overview.chapters.filter((item) => item.status !== "complete" &&
      variantData.variants.some((variant) => variant.chapterOrder === item.order && variant.id === variantData.active[item.order] && variant.status === "complete")).length;
    el("inspectorSummary").textContent = `${overview.title} · 正式文件夹严格完整 ${overview.formalComplete ?? overview.complete}/${overview.total} 章 · 待处理 ${overview.unresolvedChapters ?? overview.chapters.filter((item) => item.unresolvedCount > 0).length} 章 · 已保存但仍残缺 ${overview.acceptedPartial ?? 0} 页。原来源历史完整 ${overview.complete}/${overview.total} 章；当前阅读完整 ${readable}/${overview.total} 章。${overview.note}`;
    const list = el("inspectorChapters");
    list.replaceChildren();
    for (const item of overview.chapters) {
      if (el("inspectorIncompleteOnly").checked && item.formalComplete && !item.applied) continue;
      const row = document.createElement("div"); row.className = "inspector-chapter-choice";
      const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = selectedOrders.has(item.order);
      checkbox.title = "纳入勾选章节批量检查";
      checkbox.addEventListener("change", () => checkbox.checked ? selectedOrders.add(item.order) : selectedOrders.delete(item.order));
      const button = document.createElement("button");
      button.type = "button"; button.className = "inspector-chapter";
      button.textContent = `${String(item.order + 1).padStart(3, "0")} · ${item.name} · ${item.applied && item.formalComplete ? `已替换完成 · ${sourceName(item.applied.source)} ${item.applied.count}/${item.applied.count}张` : item.formalComplete ? `正式目录完整 · ${item.formalCount}/${item.expected}张` : `正式目录待处理 ${item.unresolvedCount}页 · 已保存 ${item.formalCount}/${item.expected}张${item.acceptedPartial ? ` · 其中接受残缺${item.acceptedPartial}张` : ""}`}`;
      button.addEventListener("click", () => void showChapter(item.order));
      row.append(checkbox, button); list.append(row);
    }
  }
  function renderStrip() {
    const strip = el("inspectorPageStrip");
    strip.replaceChildren();
    for (const page of chapter.pages) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `inspector-slot ${page.localStatus === "present" && page.taskStatus === "success" ? "present" : "missing"}`;
      button.textContent = String(page.number).padStart(3, "0");
      button.title = page.error || page.localStatus;
      button.addEventListener("click", () => void showDetail(page.number));
      strip.append(button);
    }
  }
  async function showChapter(order, focus = null) {
    const serial = ++chapterSerial;
    try {
      ++requestSerial;
      await api.cancelInspectorPreview();
      chapter = check(await api.getInspectorChapter(order));
      variantData = check(await api.getChapterVariants());
      if (serial !== chapterSerial) return;
      onlinePreviewToken = null;
      el("inspectorOnlinePreview").classList.add("hidden");
      onlineTaskId = variantData.variants.findLast((item) => item.chapterOrder === order && item.kind === "online" && item.status !== "complete")?.id ?? null;
      el("inspectorOnlineControls").classList.toggle("hidden", !onlineTaskId);
      if (onlineTaskId) void pollOnline();
      const selected = variantData.active[order] ?? "original";
      const select = el("inspectorVariantSelect"); select.replaceChildren();
      const original = document.createElement("option"); original.value = "original"; original.textContent = `原始版本 · ${chapter.expected}页`; select.append(original);
      for (const item of variantData.variants.filter((variant) => variant.chapterOrder === order)) {
        const option = document.createElement("option"); option.value = item.id; option.textContent = `${item.title} · ${item.count}页 · ${item.status}`; select.append(option);
      }
      select.value = selected;
      const targetSelect = el("inspectorVariantReassignTarget"); targetSelect.replaceChildren();
      const placeholder = document.createElement("option"); placeholder.value = ""; placeholder.textContent = "纠正关联目标"; targetSelect.append(placeholder);
      for (const item of overview.chapters.filter((item) => item.order !== order)) {
        const option = document.createElement("option"); option.value = String(item.order);
        option.textContent = `第${String(item.order + 1).padStart(3, "0")}話 · ${item.name}`; targetSelect.append(option);
      }
      const finalItem = overview.chapters.find((item) => item.order === order);
      const formallyApplied = Boolean(finalItem?.applied && finalItem.formalComplete);
      el("inspectorWorkspace").classList.toggle("applied-complete", formallyApplied);
      el("inspectorFormalNotice").classList.toggle("hidden", !formallyApplied);
      if (formallyApplied) el("inspectorFormalNotice").textContent = `第${String(order + 1).padStart(3, "0")}話已从 ${sourceName(finalItem.applied.source)} 完整替换到正式文件夹，${finalItem.applied.count}/${finalItem.applied.count} 张。原来源的历史缺页可在高级选项查看。`;
      el("inspectorVariantSummary").textContent = `目标：第${String(order + 1).padStart(3, "0")}話 · ${chapter.name} · 正式目录：${finalItem?.directory || "未知"} · ${finalItem?.applied && finalItem.formalComplete ? `已替换完成 ${finalItem.applied.count}页` : `完整 ${finalItem?.present ?? 0}/${chapter.expected} 页，已接受残缺 ${finalItem?.acceptedPartial ?? 0} 页，待处理 ${finalItem?.unresolvedCount ?? 0} 页`}`;
      el("inspectorVariantApplyBtn").disabled = !variantData.variants.some((item) => item.id === select.value && item.chapterOrder === order && item.status === "complete");
      renderStrip(); clearDetail();
      const first = focus ?? chapter.pages.find((page) => page.localStatus !== "present" || page.taskStatus !== "success")?.number;
      if (first) await showDetail(first);
      else el("inspectorCompare").textContent = `${chapter.name}：未发现缺页。`;
    } catch (error) { el("inspectorCompare").textContent = error.message; }
  }
  function panel(title, number, url, description) {
    const box = document.createElement("div"); box.className = "inspector-panel";
    const heading = document.createElement("strong"); heading.textContent = `${title}${number ? ` · 第 ${String(number).padStart(3, "0")} 页` : ""}`;
    const viewport = document.createElement("div"); viewport.className = "inspector-image-viewport";
    if (url) {
      const image = document.createElement("img"); image.src = url; image.alt = heading.textContent;
      image.addEventListener("click", () => viewport.classList.toggle("expanded"));
      viewport.append(image);
    } else viewport.textContent = description || "无可显示图片";
    const caption = document.createElement("small"); caption.textContent = description || "点击图片切换放大，滚轮浏览长图";
    box.append(heading, viewport, caption);
    return box;
  }
  function renderDetail() {
    if (!detail) return;
    const { page, previous, next, referenceUrl } = detail;
    const compare = el("inspectorCompare"); compare.replaceChildren();
    compare.append(panel("前一张有效图片", previous?.number, previous?.url, previous ? `与缺页相隔 ${page.number - previous.number} 页` : "之前没有有效图片"));
    compare.append(panel("当前缺页", page.number, referenceUrl, page.acceptedPartial ? "残缺版本已按原编号保存到正式章节" : referenceUrl ? "残缺版本尚未保存到正式章节" : page.error || `本地状态：${page.localStatus}`));
    compare.append(panel("后一张有效图片", next?.number, next?.url, next ? `与缺页相隔 ${next.number - page.number} 页` : "之后没有有效图片"));
    el("inspectorControls").classList.remove("hidden");
    el("inspectorMark").value = page.mark;
    el("inspectorSavePartialBtn").disabled = (!page.hasReference && previewState !== "partial") || page.acceptedPartial || Boolean(page.appliedVariant);
    el("inspectorSavePartialBtn").textContent = page.acceptedPartial ? "已保存到正式章节" : "接受此残缺图片并保存";
    el("inspectorReplacePartialBtn").classList.add("hidden");
    el("inspectorUnkeepBtn").classList.toggle("hidden", !page.hasReference);
    el("inspectorKeepBtn").classList.add("hidden");
    el("inspectorPreviewBtn").disabled = !page.candidateCount || (page.localStatus === "present" && page.taskStatus === "success");
    const existing = el("inspectorCandidate"); existing?.remove();
    if (page.candidateCount > 1) {
      const select = document.createElement("select"); select.id = "inspectorCandidate";
      for (let i = 0; i < page.candidateCount; i += 1) {
        const option = document.createElement("option"); option.value = String(i); option.textContent = `图片来源 ${i + 1}`; select.append(option);
      }
      el("inspectorPreviewBtn").before(select);
    }
    status(`${detail.chapter} · 第 ${page.number} 页 · 任务状态 ${page.taskStatus} · 本地状态 ${page.localStatus} · ${page.error || "无失败说明"}`);
  }
  async function showDetail(number) {
    const serial = ++requestSerial;
    previewState = null;
    try {
      await api.cancelInspectorPreview();
      const result = check(await api.getInspectorDetail(chapter.order, number));
      if (serial !== requestSerial) return;
      detail = result; renderDetail();
    } catch (error) { status(error.message); }
  }
  async function open({ source: nextSource, order = null, number = null }) {
    try {
      const result = check(await (nextSource === "reader" ? api.openReaderInspector() : api.openComicInspector()));
      if (!result.available) { window.alert(result.message); return; }
      overview = result; source = nextSource;
      el("inspectorActionResult").classList.add("hidden");
      variantData = check(await api.getChapterVariants());
      if (source === "reader") readerUI.suspendForInspector();
      else el("comicWorkspace").classList.add("hidden");
      el("inspectorWorkspace").classList.remove("hidden");
      el("inspectorWorkspace").classList.remove("show-advanced");
      el("inspectorVariantPanel").classList.add("hidden");
      renderOverview();
      window.scrollTo(0, 0);
      const target = Number.isInteger(order) ? order : overview.chapters.find((item) => item.unresolvedCount > 0)?.order;
      if (Number.isInteger(target)) await showChapter(target, number);
      else { clearDetail(); el("inspectorCompare").textContent = "全部完整。"; }
      clearInterval(batchTimer);
      batchTimer = setInterval(() => { if (source) void pollBatch(); }, 1300);
      onlineTimer = setInterval(() => { if (source && onlineTaskId) void pollOnline(); }, 1300);
      await pollBatch();
    } catch (error) { window.alert(`缺页检查无法打开：${error.message}`); }
  }
  async function close() {
    ++requestSerial;
    clearInterval(batchTimer); batchTimer = null;
    clearInterval(onlineTimer); onlineTimer = null;
    await api.cancelInspectorPreview();
    el("inspectorWorkspace").classList.add("hidden");
    el("inspectorCompare").replaceChildren();
    if (source === "reader") readerUI.restoreFromInspector();
    else if (source === "comic") el("comicWorkspace").classList.remove("hidden");
    source = null; chapter = null; detail = null;
  }
  el("inspectorBackBtn").addEventListener("click", () => void close());
  el("inspectorAdvancedBtn").addEventListener("click", () => el("inspectorWorkspace").classList.toggle("show-advanced"));
  el("inspectorChangeSourceBtn").addEventListener("click", () => {
    if (!chapter) return;
    el("inspectorVariantPanel").classList.remove("hidden");
    el("inspectorVariantUrl").focus();
    el("inspectorVariantPanel").scrollIntoView({ block: "nearest" });
  });
  el("inspectorCheckPartialBtn").addEventListener("click", () => {
    const target = chapter?.pages.find((page) => page.localStatus !== "present" || page.taskStatus !== "success");
    if (target) void showDetail(target.number);
    else status("本章没有需要处理的缺页");
    el("inspectorControls").scrollIntoView({ block: "nearest" });
  });
  el("inspectorOpenChapterBtn").addEventListener("click", async () => {
    if (!chapter) return;
    try { check(await api.openComicChapterFolder(chapter.order)); } catch (error) { status(`打开章节文件夹失败：${error.message}`); }
  });
  el("inspectorRetryMissingBtn").addEventListener("click", async () => {
    if (source !== "comic" || !chapter) { status("请到漫画下载页继续原来源任务"); return; }
    if (!window.confirm("将重试原任务中所有未完成章节的缺页。已保存的健康图片不会重新下载，已正式替换的章节会跳过。继续？")) return;
    try { await close(); comicUI.retryMissing(); } catch (error) { status(error.message); }
  });
  el("inspectorVariantProbeBtn").addEventListener("click", async () => {
    const output = el("inspectorVariantStatus");
    try {
      const address = new URL(el("inspectorVariantUrl").value.trim());
      if (!["http:", "https:"].includes(address.protocol)) throw new Error("请输入 HTTP 或 HTTPS 网页地址");
      output.textContent = "正在检查替代章节网页…";
      if (!chapter) throw new Error("请先选择章节");
      const page = check(await api.probeChapterVariantUrl(address.href, chapter.order));
      onlinePreviewToken = page.token;
      el("inspectorOnlineDetails").textContent = `目标：第${String(chapter.order + 1).padStart(3, "0")}話 · ${chapter.name}。来源：${page.workTitle || "来源作品"} · ${page.title} · ${page.count} 页 · ${page.sourceHost}。请对照原章节确认内容，页数可以不同。`;
      const samples = el("inspectorOnlineSamples"); samples.replaceChildren();
      for (const sample of page.samples) {
        const figure = document.createElement("figure");
        const image = document.createElement("img"); image.src = sample.image; image.alt = `第${sample.number}页预览`;
        const caption = document.createElement("figcaption"); caption.textContent = `第${sample.number}页 · ${sample.width}×${sample.height}`;
        figure.append(image, caption); samples.append(figure);
      }
      el("inspectorOnlinePreview").classList.remove("hidden");
      output.textContent = "在线章节已识别。确认内容属于本话后，再下载整话；原始文件保持不变。";
    } catch (error) { output.textContent = `网页检查失败：${error.message}。可改用本地章节图片文件夹。`; }
  });
  el("inspectorOnlineStartBtn").addEventListener("click", async () => {
    if (!chapter || !onlinePreviewToken) return;
    if (!window.confirm(`目标：第${String(chapter.order + 1).padStart(3, "0")}話 · ${chapter.name}\n请核对在线来源确实是这一话。确认下载为此话的独立替代版本？\n原始章节和任务文件不会修改。`)) return;
    try {
      const result = check(await api.startOnlineChapterVariant(chapter.order, onlinePreviewToken));
      onlineTaskId = result.item.id; onlinePreviewToken = null;
      shownOnlinePages.clear(); onlineLatest.replaceChildren();
      el("inspectorOnlinePreview").classList.add("hidden");
      el("inspectorOnlineControls").classList.remove("hidden");
      await pollOnline();
    } catch (error) { el("inspectorVariantStatus").textContent = error.message; }
  });
  for (const [id, action] of [["inspectorOnlinePauseBtn", "pauseOnlineChapterVariant"], ["inspectorOnlineCancelBtn", "cancelOnlineChapterVariant"]]) {
    el(id).addEventListener("click", async () => { try { check(await api[action]()); await pollOnline(); } catch (error) { el("inspectorVariantStatus").textContent = error.message; } });
  }
  el("inspectorOnlineResumeBtn").addEventListener("click", async () => {
    if (!onlineTaskId) return;
    try { check(await api.resumeOnlineChapterVariant(onlineTaskId)); await pollOnline(); }
    catch (error) { el("inspectorVariantStatus").textContent = error.message; }
  });
  el("inspectorOpenReferencesBtn").addEventListener("click", async () => { try { const result = check(await api.openInspectorReferences()); el("inspectorReferenceStatus").textContent = result.directory; } catch (error) { el("inspectorReferenceStatus").textContent = error.message; } });
  el("inspectorExportReferencesBtn").addEventListener("click", async () => { try { const result = check(await api.exportInspectorReferences()); if (!result.canceled) el("inspectorReferenceStatus").textContent = `已导出 ${result.count} 张：${result.destination}`; } catch (error) { el("inspectorReferenceStatus").textContent = error.message; } });
  const batchOrders = () => {
    const scope = el("inspectorBatchScope").value;
    if (scope === "current") return chapter ? [chapter.order] : [];
    if (scope === "selected") return [...selectedOrders];
    return overview?.chapters.filter((item) => item.status !== "complete").map((item) => item.order) ?? [];
  };
  const renderBatch = (batch) => {
    lastBatch = batch;
    lastBatchSignature = JSON.stringify(batch);
    el("inspectorBatchStatus").textContent = `批量检查：${batch.status} · ${batch.done}/${batch.total} 页。严格有效与残缺参考分开记录。`;
    const chapterFilter = el("inspectorBatchChapterFilter");
    const previousChapter = chapterFilter.value;
    const chapterOrders = [...new Set(batch.items.map((item) => item.order))];
    if (chapterFilter.options.length !== chapterOrders.length + 1) {
      chapterFilter.replaceChildren();
      const all = document.createElement("option"); all.value = "all"; all.textContent = "全部"; chapterFilter.append(all);
      for (const order of chapterOrders) { const option = document.createElement("option"); option.value = String(order); option.textContent = `第${order + 1}话`; chapterFilter.append(option); }
      chapterFilter.value = previousChapter;
    }
    const grid = el("inspectorBatchGrid"); grid.replaceChildren();
    for (const item of batch.items) {
      if (chapterFilter.value !== "all" && Number(chapterFilter.value) !== item.order) continue;
      if (el("inspectorBatchStateFilter").value !== "all" && el("inspectorBatchStateFilter").value !== item.state) continue;
      const card = document.createElement("div"); card.className = "inspector-batch-card";
      const title = document.createElement("strong"); title.textContent = `${item.order + 1}话 · ${String(item.number).padStart(3, "0")}`;
      const state = document.createElement("small"); state.textContent = `${item.state}${item.duplicateSha ? " · 与其他页同SHA" : ""}${item.hasReference ? " · 已保留" : ""}`;
      if (item.state === "partial" && item.hasReference) {
        const select = document.createElement("input"); select.type = "checkbox";
        const key = `${item.order}:${item.number}`; select.checked = selectedPartialPages.has(key);
        select.title = "选中此残缺参考图，稍后保存到原章节";
        select.addEventListener("change", () => select.checked ? selectedPartialPages.add(key) : selectedPartialPages.delete(key));
        card.append(select);
      }
      card.append(title);
      if (item.imageUrl) { const image = document.createElement("img"); image.src = item.imageUrl; image.alt = title.textContent; image.loading = "lazy"; card.append(image); }
      card.append(state);
      const inspect = document.createElement("button"); inspect.type = "button"; inspect.textContent = "查看对照"; inspect.className = "btn ghost compact";
      inspect.addEventListener("click", () => void showChapter(item.order, item.number)); card.append(inspect);
      if (item.state === "partial" && !item.hasReference) {
        const keep = document.createElement("button"); keep.type = "button"; keep.className = "btn ghost compact"; keep.textContent = "保留参考";
        keep.addEventListener("click", async () => { try { check(await api.keepInspectorBatchPage(item.order, item.number)); await pollBatch(); } catch (error) { el("inspectorBatchStatus").textContent = error.message; } });
        card.append(keep);
      }
      grid.append(card);
    }
  };
  const pollBatch = async () => {
    try { const result = check(await api.getInspectorBatch()); if (JSON.stringify(result.batch) !== lastBatchSignature) renderBatch(result.batch); }
    catch (error) { el("inspectorBatchStatus").textContent = error.message; }
  };
  el("inspectorBatchChapterFilter").addEventListener("change", () => { if (lastBatch) renderBatch(lastBatch); });
  el("inspectorBatchStateFilter").addEventListener("change", () => { if (lastBatch) renderBatch(lastBatch); });
  el("inspectorBatchPlanBtn").addEventListener("click", async () => {
    try { const plan = check(await api.planInspectorBatch(batchOrders())).plan;
      el("inspectorBatchStatus").textContent = `预计检查 ${plan.total} 页；无候选地址 ${plan.withoutCandidates} 页；可复用缓存 ${plan.cached}；预计新请求 ${plan.requests}。保存于 ${plan.saveDirectory}`;
    } catch (error) { el("inspectorBatchStatus").textContent = error.message; }
  });
  el("inspectorBatchStartBtn").addEventListener("click", async () => {
    try { const orders = batchOrders(); const plan = check(await api.planInspectorBatch(orders)).plan;
      if (!plan.total) throw new Error("当前范围没有带候选地址的缺页");
      if (!window.confirm(`将检查 ${plan.total} 个缺页，预计最多 ${plan.requests} 次新请求。\n缓存保存到：${plan.saveDirectory}\n确认开始？`)) return;
      renderBatch(check(await api.startInspectorBatch(orders)).batch);
    } catch (error) { el("inspectorBatchStatus").textContent = error.message; }
  });
  el("inspectorBatchSavePartialBtn").addEventListener("click", async () => {
    const pages = [...selectedPartialPages].map((key) => { const [order, number] = key.split(":").map(Number); return { order, number }; });
    if (!pages.length) { el("inspectorBatchStatus").textContent = "请先勾选已经保留参考图的残缺页，并标记为“不影响阅读”。"; return; }
    if (!window.confirm(`将选中的 ${pages.length} 张残缺参考图按原页码保存到正式章节？已有编号文件绝不覆盖；原始下载仍保留未完成状态。`)) return;
    try {
      const { results } = check(await api.saveInspectorPartialBatch(pages));
      const success = results.filter((item) => item.ok); const failed = results.filter((item) => !item.ok);
      for (const item of success) selectedPartialPages.delete(`${item.order}:${item.number}`);
      el("inspectorBatchStatus").textContent = `已保存 ${success.length} 张，失败/跳过 ${failed.length} 张。${failed.slice(0, 4).map((item) => `第${item.order + 1}话${item.number}页：${item.error}`).join("；")} ${success.slice(0, 2).map((item) => item.file).join("；")}`;
      overview = check(await api.refreshInspector()); renderOverview();
      if (chapter) await showChapter(chapter.order);
    } catch (error) { el("inspectorBatchStatus").textContent = error.message; }
  });
  for (const [id, action] of [["inspectorBatchPauseBtn", "pauseInspectorBatch"], ["inspectorBatchResumeBtn", "resumeInspectorBatch"], ["inspectorBatchCancelBtn", "cancelInspectorBatch"]]) {
    el(id).addEventListener("click", async () => { try { renderBatch(check(await api[action]()).batch); } catch (error) { el("inspectorBatchStatus").textContent = error.message; } });
  }
  el("inspectorVariantChooseBtn").addEventListener("click", async () => {
    if (!chapter) return;
    const output = el("inspectorVariantStatus");
    try {
      const result = check(await api.chooseLocalChapterVariant(chapter.order));
      if (result.canceled) return;
      const preview = result.preview;
      output.textContent = `待确认：${preview.sourceDirectory} · ${preview.count} 张。首/中/末：${preview.samples.map((page) => `${page.sourceName} ${page.width}×${page.height}`).join("；")}。请自行确认与本话内容相同。`;
      if (!window.confirm(`将 ${preview.count} 张图片作为「${chapter.name}」的独立替代版本导入？\n原始 ${chapter.expected} 页不会修改。\n请确认图片内容确实属于同一话。`)) return;
      const imported = check(await api.confirmLocalChapterVariant(result.token));
      output.textContent = `已导入 ${imported.item.count} 张；请核对后手动设为默认阅读版本。`;
      await showChapter(chapter.order);
    } catch (error) { output.textContent = `导入失败：${error.message}`; }
  });
  el("inspectorVariantActivateBtn").addEventListener("click", async () => {
    if (!chapter) return;
    const id = el("inspectorVariantSelect").value;
    try {
      check(await api.activateChapterVariant(chapter.order, id));
      variantData = check(await api.getChapterVariants());
      renderOverview(); await showChapter(chapter.order);
      el("inspectorVariantStatus").textContent = `已将${id === "original" ? "原始版本" : "替代版本"}设为本话默认阅读版本。`;
    } catch (error) { el("inspectorVariantStatus").textContent = error.message; }
  });
  el("inspectorVariantSelect").addEventListener("change", () => {
    el("inspectorVariantApplyBtn").disabled = !chapter || !variantData.variants.some((item) => item.id === el("inspectorVariantSelect").value && item.chapterOrder === chapter.order && item.status === "complete");
  });
  el("inspectorVariantApplyBtn").addEventListener("click", async () => {
    if (!chapter) return;
    const order = chapter.order; const id = el("inspectorVariantSelect").value;
    try {
      const { token, plan } = check(await api.planApplyChapterVariant(order, id));
      const message = `漫画：${plan.workTitle}\n目标：第${String(order + 1).padStart(3, "0")}話 · ${plan.chapterName}\n正式目录：${plan.targetDirectory}\n原文件：${plan.originalCount}张\n替代来源：${plan.source}\n替代图片：${plan.count}张，全部通过校验\n旧章节备份：${plan.backupDirectory}\n完成后：${plan.structure}\n\n确认将整话应用到正式章节文件夹？`;
      if (!window.confirm(message)) return;
      const result = check(await api.applyChapterVariantOfficial(order, id, token));
      overview = check(await api.refreshInspector()); renderOverview(); await showChapter(order);
      el("inspectorVariantStatus").textContent = `第${String(order + 1).padStart(3, "0")}話替换成功 · ${plan.source} · ${plan.count}/${plan.count}张。正式文件夹：${result.targetDirectory}。旧版备份：${result.backupPath || "原目录原本不存在"}。可点击“打开章节文件夹”查看。`;
      showActionResult(`第${String(order + 1).padStart(3, "0")}話替换成功 · ${sourceName(plan.source)} · ${plan.count}/${plan.count}张。正式文件夹：${result.targetDirectory}。旧版备份：${result.backupPath || "原目录原本不存在"}。`);
    } catch (error) { el("inspectorVariantStatus").textContent = `应用失败：${error.message}`; }
  });
  el("inspectorVariantReassignBtn").addEventListener("click", async () => {
    if (!chapter) return;
    const fromOrder = chapter.order, toOrder = Number(el("inspectorVariantReassignTarget").value);
    const id = el("inspectorVariantSelect").value;
    if (!el("inspectorVariantReassignTarget").value || id === "original") { el("inspectorVariantStatus").textContent = "请选择完整替代版和正确的目标话数。"; return; }
    const target = overview.chapters.find((item) => item.order === toOrder);
    if (!target || !window.confirm(`将当前关联第${String(fromOrder + 1).padStart(3, "0")}話的替代版，另存关联到第${String(toOrder + 1).padStart(3, "0")}話 · ${target.name}？\n请确认两话画面内容相同。原版本和正式文件夹不会删除或覆盖。`)) return;
    try {
      const result = check(await api.reassociateChapterVariant(fromOrder, id, toOrder));
      await showChapter(toOrder);
      el("inspectorVariantSelect").value = result.item.id;
      el("inspectorVariantApplyBtn").disabled = false;
      el("inspectorVariantStatus").textContent = `已将完整版本安全复制关联到第${String(toOrder + 1).padStart(3, "0")}話。请核对后再应用到正式章节文件夹。`;
    } catch (error) { el("inspectorVariantStatus").textContent = error.message; }
  });
  el("inspectorRefreshBtn").addEventListener("click", async () => {
    if (!source) return;
    try {
      const order = detail?.order ?? chapter?.order;
      const number = detail?.page.number;
      overview = check(await api.refreshInspector());
      renderOverview();
      if (Number.isInteger(order)) await showChapter(order, number);
    } catch (error) { status(`刷新失败：${error.message}`); }
  });
  el("inspectorIncompleteOnly").addEventListener("change", renderOverview);
  el("inspectorZoom").addEventListener("input", (event) => el("inspectorCompare").style.setProperty("--inspector-zoom", `${event.target.value}%`));
  el("inspectorMark").addEventListener("change", async (event) => {
    if (!detail) return;
    try { check(await api.markInspectorPage(detail.order, detail.page.number, event.target.value)); detail.page.mark = event.target.value;
      el("inspectorSavePartialBtn").disabled = event.target.value !== "readable" || !detail.page.hasReference || detail.page.acceptedPartial; }
    catch (error) { status(error.message); }
  });
  const step = (delta) => {
    if (!detail || !chapter) return;
    const missing = chapter.pages.filter((page) => page.localStatus !== "present" || page.taskStatus !== "success").map((page) => page.number);
    const target = missing[missing.indexOf(detail.page.number) + delta];
    if (target) void showDetail(target);
  };
  el("inspectorPreviousBtn").addEventListener("click", () => step(-1));
  el("inspectorNextBtn").addEventListener("click", () => step(1));
  el("inspectorPreviewBtn").addEventListener("click", async () => {
    if (!detail) return;
    const serial = requestSerial; const order = detail.order; const number = detail.page.number;
    el("inspectorCancelBtn").classList.remove("hidden"); status("正在获取当前页图片…");
    try {
      const candidateIndex = Number(el("inspectorCandidate")?.value ?? 0);
      const result = check(await api.previewInspectorPage(order, number, candidateIndex));
      if (serial !== requestSerial) return;
      const viewport = el("inspectorCompare").children[1]?.querySelector(".inspector-image-viewport");
      if (viewport && result.imageUrl) {
        const image = document.createElement("img"); image.src = result.imageUrl; image.alt = "当前页预览";
        viewport.replaceChildren(image);
      }
      previewCandidate = candidateIndex;
      previewState = result.state;
      el("inspectorKeepBtn").classList.toggle("hidden", result.state !== "partial");
      el("inspectorSavePartialBtn").disabled = (result.state !== "partial" && !detail.page.hasReference) || detail.page.acceptedPartial;
      el("inspectorReplacePartialBtn").classList.toggle("hidden", !detail.page.acceptedPartial || result.state !== "valid");
      status(`${result.message} · ${result.bytes} 字节${result.sameAsEarlierCandidate ? " · 与此前预览来源内容相同" : ""}`);
    } catch (error) { if (serial === requestSerial) status(`预览失败：${error.message}`); }
    finally { el("inspectorCancelBtn").classList.add("hidden"); }
  });
  el("inspectorCancelBtn").addEventListener("click", () => { void api.cancelInspectorPreview(); status("预览已取消"); });
  el("inspectorKeepBtn").addEventListener("click", async () => {
    if (!detail) return;
    try { check(await api.keepInspectorPage(detail.order, detail.page.number, previewCandidate)); await showDetail(detail.page.number); }
    catch (error) { status(error.message); }
  });
  el("inspectorSavePartialBtn").addEventListener("click", async () => {
    if (!detail || !window.confirm(`将第${String(detail.order + 1).padStart(3, "0")}話第${String(detail.page.number).padStart(3, "0")}页的残缺参考图保存到正式章节？\n它仍是残缺页，原始任务不会被标记完整。`)) return;
    try {
      if (!detail.page.hasReference && previewState === "partial") check(await api.keepInspectorPage(detail.order, detail.page.number, previewCandidate));
      if (detail.page.mark !== "readable") check(await api.markInspectorPage(detail.order, detail.page.number, "readable"));
      const result = check(await api.saveInspectorPartial(detail.order, detail.page.number));
      overview = check(await api.refreshInspector()); renderOverview(); await showChapter(detail.order, detail.page.number);
      status(`已保存残缺图片：${result.file}。原始下载仍未完整。`);
      showActionResult(`第${String(detail.order + 1).padStart(3, "0")}話第${String(detail.page.number).padStart(3, "0")}页已保存到正式章节文件夹。此图仍是残缺版本，原来源下载历史保持未完成。`);
    } catch (error) { status(`保存失败：${error.message}`); }
  });
  el("inspectorReplacePartialBtn").addEventListener("click", async () => {
    if (!detail || !window.confirm(`完整图片已通过严格校验。确认备份第${detail.page.number}页已接受的残缺版本，并用完整图片替换？其他页不变。`)) return;
    try {
      const result = check(await api.replaceInspectorPartial(detail.order, detail.page.number, previewCandidate));
      overview = check(await api.refreshInspector()); renderOverview(); await showChapter(detail.order, detail.page.number);
      status(`完整图片已保存：${result.file}；原残缺版本已备份：${result.backup}`);
    } catch (error) { status(`替换失败：${error.message}`); }
  });
  el("inspectorUnkeepBtn").addEventListener("click", async () => {
    if (!detail) return;
    try { check(await api.unkeepInspectorPage(detail.order, detail.page.number)); await showDetail(detail.page.number); }
    catch (error) { status(error.message); }
  });
  return { open, close, isActive: () => source !== null };
}
