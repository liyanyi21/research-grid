/* ResearchGrid. Zotero adapter inspired by LitMatrix 1.1.0. AGPL-3.0-or-later. */
(function (root) {
  "use strict";
  const excerptGap = "\n[中间部分因长度限制省略]\n";
  const pageHeading = page => `[P${page}]\n`;
  const printPages = pages => pages.map(({ page, text }) => pageHeading(page) + text).join("\n\n");

  function takePageText(pages, budget, fromEnd = false) {
    const selected = [];
    for (const { page, text } of pages) {
      const separator = selected.length ? 2 : 0;
      const allowance = budget - separator - pageHeading(page).length;
      if (allowance <= 0) break;
      const excerpt = text.length <= allowance ? text : fromEnd ? text.slice(-allowance) : text.slice(0, allowance);
      selected.push({ page, text: excerpt });
      budget -= separator + pageHeading(page).length + excerpt.length;
    }
    return selected;
  }
  function pageExcerpt(pages, limit) {
    const text = printPages(pages);
    if (text.length <= limit) return { text, pages, truncated: false };
    const budget = limit - excerptGap.length;
    const prefixBudget = Math.floor(budget * 0.75);
    const prefix = takePageText(pages, prefixBudget);
    const suffix = takePageText([...pages].reverse(), budget - prefixBudget, true).reverse();
    const boundary = prefix.at(-1);
    if (boundary.page === suffix[0].page) {
      boundary.text += excerptGap + suffix.shift().text;
      const combined = [...prefix, ...suffix];
      return { text: printPages(combined), pages: combined, truncated: true };
    }
    return { text: printPages(prefix) + excerptGap + printPages(suffix), pages: [...prefix, ...suffix], truncated: true };
  }

  const sharedNoteTag = "_researchgrid:shared:v1";
  const ratingFieldID = "researchgrid_rating";
  const ratingField = { id: ratingFieldID, label: "ResearchGrid 用户评分", visible: true };
  const excerptNoteTag = "_researchgrid:excerpts:v1";
  const excerptFragment = "#rg-excerpt-v1=";
  const readingFragment = "#rg-reading-markdown-v1";
  const readingPrefix = "<!-- 研矩阅读笔记 v1";
  const pageNumber = value => Number.isSafeInteger(value) && value >= 0;
  const normalizedText = value => typeof value === "string" ? value.replace(/\r\n?/g, "\n").trim() : "";

  function pdfPosition(raw) {
    try {
      const value = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!pageNumber(value?.pageIndex)) return null;
      const position = { pageIndex: value.pageIndex };
      for (const name of ["rects", "nextPageRects"]) {
        const rects = value[name];
        if (Array.isArray(rects) && rects.length && rects.every(rect =>
          Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite))) {
          position[name] = rects.map(rect => [...rect]);
        }
      }
      return position;
    } catch (_) { return null; }
  }

  // Store visible quotes and comments in ordinary Zotero note table cells. The
  // source link's fragment carries portable item keys and the physical anchor;
  // both rich text cells can survive Zotero editing/normalizing the note HTML.
  class ExcerptNote {
    constructor(repo, note) {
      this.repo = repo;
      const initial = '<div data-schema-version="9"><h1>研矩 · 原文摘录</h1><table><tbody><tr><th><p>位置</p></th><th><p>原文</p></th><th><p>我的批注</p></th></tr></tbody></table></div>';
      this.doc = new repo.Parser().parseFromString(`<html><body>${note ? note.getNote() : initial}</body></html>`, "text/html");
      this.table = this.doc.body.querySelector("table");
      this.cards = new Map();
      this.nodes = new Map();
      const malformed = () => new Error("原文摘录笔记中的表格或来源标记已变化，请先在 Zotero 中核对该笔记。");
      if (!this.table) throw malformed();
      for (const tr of this.table.querySelectorAll("tr")) {
        if (tr.querySelector("th")) continue;
        const cells = [...tr.children];
        const href = cells[0]?.querySelector("a")?.getAttribute("href") || "";
        const at = href.indexOf(excerptFragment);
        if (at < 0 || cells.length !== 3) throw malformed();
        let target;
        try { target = JSON.parse(decodeURIComponent(href.slice(at + excerptFragment.length))); } catch (_) { throw malformed(); }
        if (!target || typeof target.id !== "string" || !target.id || this.cards.has(target.id)
          || !["manual", "selection", "annotation"].includes(target.source)
          || typeof target.attachmentKey !== "string" || typeof target.annotationKey !== "string"
          || typeof target.pageLabel !== "string" || !(target.pageIndex === null || pageNumber(target.pageIndex))) throw malformed();
        const content = cell => [...cell.childNodes].map(repo.C.plainNode).join("").trim();
        this.cards.set(target.id, { ...target, position: pdfPosition(target.position), text: content(cells[1]), comment: content(cells[2]) });
        this.nodes.set(target.id, tr);
      }
      this.dirty = false;
    }
    readingSection() {
      const malformed = () => new Error("阅读笔记的 Markdown 分区已变化，请先在 Zotero 中核对标题和正文代码块。");
      const anchors = [...this.doc.body.querySelectorAll("h2 a[href]")].filter(a => a.getAttribute("href").endsWith(readingFragment));
      const blocks = [...this.doc.body.querySelectorAll("pre")].filter(pre => pre.textContent.startsWith(readingPrefix));
      if (!anchors.length && !blocks.length) return { markdown: "", block: null };
      if (anchors.length !== 1 || blocks.length !== 1 || anchors[0].closest("h2").nextElementSibling !== blocks[0]) throw malformed();
      const block = blocks[0];
      const sourceText = node => {
        if (node.nodeType === 3) return node.textContent;
        if (node.nodeName === "BR") return "\n";
        if (node === block || (node.nodeName === "CODE" && !node.attributes.length)) return [...node.childNodes].map(sourceText).join("");
        // A native rich-text edit inside the source block needs review before
        // replacing it with the plain Markdown from the matrix.
        throw malformed();
      };
      const source = sourceText(block);
      const split = source.indexOf("\n");
      const header = source.slice(0, split);
      const matched = /^<!-- 研矩阅读笔记 v1(?: eol=([0-9]+[cr](?:,[0-9]+[cr])*))? -->$/.exec(header);
      if (split < 0 || !matched) throw malformed();
      const endings = new Map();
      for (const entry of matched[1]?.split(",") || []) {
        const ordinal = Number(entry.slice(0, -1));
        if (!Number.isSafeInteger(ordinal) || endings.has(ordinal)) throw malformed();
        endings.set(ordinal, entry.endsWith("c") ? "\r\n" : "\r");
      }
      let ordinal = 0;
      return { block, markdown: source.slice(split + 1).replace(/\n/g, () => endings.get(ordinal++) || "\n") };
    }
    setReadingMarkdown(paper, markdown, expected) {
      const current = this.readingSection();
      if (current.markdown !== expected) throw new Error("阅读笔记已在 Zotero 或其他项目中修改，请刷新后核对。");
      if (current.markdown === markdown) return;
      let block = current.block;
      if (!block) {
        const heading = this.doc.createElement("h2"), link = this.doc.createElement("a");
        link.setAttribute("href", this.repo.C.itemLink(this.repo.Z.Libraries.get(paper.libraryID), paper.key) + readingFragment);
        link.textContent = "阅读笔记 · Markdown";
        heading.append(link);
        block = this.doc.createElement("pre");
        this.table.after(heading, block);
      }
      // The native editor normalizes code blocks to LF. Remember any original
      // CR/CRLF delimiters by line ordinal. A printable first line protects
      // body-leading blank lines across HTML's special <pre> newline rule.
      let ordinal = 0;
      const endings = [];
      const text = markdown.replace(/\r\n|\r|\n/g, eol => {
        if (eol !== "\n") endings.push(String(ordinal) + (eol === "\r\n" ? "c" : "r"));
        ordinal++;
        return "\n";
      });
      block.textContent = readingPrefix + (endings.length ? " eol=" + endings.join(",") : "") + " -->\n" + text;
      this.dirty = true;
    }
    cell(text) {
      const cell = this.doc.createElement("td");
      cell.innerHTML = this.repo.C.valueHTML(text);
      return cell;
    }
    locationCell(paper, target) {
      const lib = this.repo.Z.Libraries.get(paper.libraryID);
      let url = target.attachmentKey ? this.repo.C.pdfLink(lib, target.attachmentKey, target.annotationKey) : this.repo.C.itemLink(lib, paper.key);
      if (target.pageIndex !== null) url += (url.includes("?") ? "&" : "?") + "page=" + (target.pageIndex + 1);
      const link = this.doc.createElement("a");
      link.setAttribute("href", url + excerptFragment + encodeURIComponent(JSON.stringify(target)));
      link.textContent = target.pageLabel ? `第 ${target.pageLabel} 页` : target.pageIndex !== null ? `PDF 第 ${target.pageIndex + 1} 页` : "原文";
      const loc = this.cell("");
      loc.firstElementChild.append(link);
      return loc;
    }
    add(paper, candidate) {
      const { text, comment, ...source } = candidate;
      for (const card of this.cards.values()) {
        if (card.attachmentKey !== source.attachmentKey) continue;
        if (source.annotationKey && card.annotationKey === source.annotationKey) return false;
        if (card.text !== text || card.pageIndex !== source.pageIndex) continue;
        if (card.source === "manual" && source.source === "manual") return false;
        if (card.source === "manual" || source.source === "manual" || (card.annotationKey && source.annotationKey)
          || JSON.stringify(card.position) !== JSON.stringify(source.position)) continue;
        // A saved selection can later acquire a native highlight. Keep its
        // card ID and the user's own comment while adopting the native anchor.
        if (source.annotationKey) {
          const target = { id: card.id, ...source };
          this.nodes.get(card.id).children[0].replaceWith(this.locationCell(paper, target));
          Object.assign(card, target);
          if (!card.comment && comment) this.edit(card.id, comment, "");
          this.dirty = true;
        }
        return false;
      }
      let id;
      do { id = this.repo.Z.Utilities.generateObjectKey(); } while (this.cards.has(id));
      const target = { id, ...source };
      const loc = this.locationCell(paper, target);
      const tr = this.doc.createElement("tr");
      tr.append(loc, this.cell(text), this.cell(comment));
      (this.table.querySelector("tbody") || this.table).append(tr);
      this.cards.set(id, { ...target, text, comment });
      this.nodes.set(id, tr);
      this.dirty = true;
      return true;
    }
    edit(id, comment, expected) {
      const card = this.cards.get(id);
      if (!card || card.comment !== expected) throw new Error("这条摘录已在其他窗口修改或移除，请刷新后重试。");
      if (card.comment === comment) return;
      this.nodes.get(id).children[2].replaceWith(this.cell(comment));
      card.comment = comment;
      this.dirty = true;
    }
    remove(expected) {
      const card = this.cards.get(expected?.id);
      if (!card || card.text !== expected.text || card.comment !== expected.comment) throw new Error("这条摘录已在其他窗口修改或移除，请刷新后重试。");
      this.nodes.get(card.id).remove();
      this.nodes.delete(card.id);
      this.cards.delete(card.id);
      this.dirty = true;
    }
  }
  class Repository {
    constructor(Zotero, Core = root.PLMCore, Parser = root.DOMParser, options = {}) {
      this.Z = Zotero;
      this.C = Core;
      this.Parser = Parser;
      this.sharedProjectFields = typeof options.sharedProjectFields === "function" ? options.sharedProjectFields : null;
      this.sharedFieldID = typeof options.sharedFieldID === "function" ? options.sharedFieldID : (_project, id) => id;
    }
    projects() {
      const result = [];
      for (const lib of this.Z.Libraries.getAll()) {
        if (!["user", "group"].includes(lib.libraryType)) continue;
        const collections = this.Z.Collections.getByLibrary(lib.libraryID, true);
        const byID = new Map(collections.map(c => [c.id, c]));
        for (const col of collections) {
          const path = [col.name];
          const seen = new Set([col.id]);
          for (let parent = byID.get(col.parentID); parent && !seen.has(parent.id); parent = byID.get(parent.parentID)) {
            seen.add(parent.id);
            path.unshift(parent.name);
          }
          result.push({ id: this.C.projectID(lib, col.key), libraryID: lib.libraryID,
            libraryName: lib.name, libraryType: lib.libraryType, parentKey: byID.get(col.parentID)?.key || null,
            collectionKey: col.key, name: col.name, path: path.join(" / "),
            label: `${lib.name} / ${path.join(" / ")}`, library: lib, collection: col });
        }
      }
      return result;
    }
    mainWindow() {
      const host = this.Z.ProjectLitMatrix?.hostWindow;
      if (host && !host.closed && host.ZoteroPane) return host;
      const recent = this.Z.getMainWindow();
      if (recent?.ZoteroPane) return recent;
      return this.Z.getMainWindows?.().find(win => win.ZoteroPane && !win.closed) || null;
    }
    currentProject() {
      const pane = this.mainWindow()?.ZoteroPane;
      let collection;
      try {
        const selected = pane?.getSelectedCollections?.();
        collection = selected ? (selected.length === 1 ? selected[0] : null) : pane?.getSelectedCollection();
      } catch (_) { /* multiple selection */ }
      if (!collection) return null;
      return this.projects().find(p => p.libraryID === collection.libraryID && p.collectionKey === collection.key) || null;
    }
    currentProjects() {
      const pane = this.mainWindow()?.ZoteroPane;
      let collections;
      try {
        const selected = pane?.getSelectedCollections?.();
        collections = selected || [pane?.getSelectedCollection?.()].filter(Boolean);
      } catch (_) { return []; }
      if (!Array.isArray(collections) || !collections.length) return [];
      const projects = this.projects(), seen = new Set(), result = [];
      for (const collection of collections) {
        const project = projects.find(p => p.libraryID === collection?.libraryID && p.collectionKey === collection?.key);
        if (!project || seen.has(project.id)) continue;
        seen.add(project.id);
        result.push(project);
      }
      return result;
    }
    async itemsFor(project, recursive) {
      const cols = [project.collection];
      if (recursive) cols.push(...this.Z.Collections.getByParent(project.collection.id, true));
      const ids = new Set();
      for (const col of cols) {
        if (col.loadDataType) await col.loadDataType("childItems");
        for (const id of col.getChildItems(true)) ids.add(id);
      }
      const all = ids.size ? await this.Z.Items.getAsync([...ids]) : [];
      return all.filter(it => it && !it.deleted && !it.parentID && (it.isRegularItem() || it.isAttachment()));
    }
    paperIdentity(paper) { return `${paper.libraryID}:${paper.id}:${paper.key}`; }
    async childNotes(paper, cache) {
      if (!paper.isRegularItem()) return [];
      const read = async () => {
        await this.Z.Items.loadDataTypes([paper], ["childItems"]);
        const ids = [...new Set(paper.getNotes())];
        const notes = ids.length ? await this.Z.Items.getAsync(ids) : [];
        await this.Z.Items.loadDataTypes(notes.filter(Boolean), ["note", "tags"]);
        return notes;
      };
      if (!cache) return read();
      const key = this.paperIdentity(paper);
      if (!cache.has(key)) cache.set(key, read());
      return cache.get(key);
    }
    sharedSchema(source, fields) {
      if (!Array.isArray(fields)) throw new Error("共享字段配置无效，请刷新项目后重试。");
      fields = JSON.parse(JSON.stringify(fields)).filter(field => field.id !== ratingFieldID);
      const fieldIDs = Object.fromEntries(fields.map(field => {
        const id = this.sharedFieldID(source, field.id);
        if (typeof id !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/.test(id) || id === ratingFieldID) throw new Error("共享字段标识无效，请重新核对项目字段。");
        return [field.id, id];
      }));
      return { ...source, fields, fieldIDs };
    }
    sharedSchemas(project, context) {
      if (context?.byTag) return [...context.byTag.values()].filter(source => source.libraryID === project.libraryID);
      const sources = this.projects().filter(source => source.libraryID === project.libraryID && !source.collection.deleted);
      if (!sources.some(source => source.id === project.id)) sources.push(project);
      return sources.map(source => {
        const fields = source.id === project.id ? project.fields || this.sharedProjectFields(source) : this.sharedProjectFields(source);
        return this.sharedSchema(source, fields);
      });
    }
    sharedContext(project) {
      return this.sharedProjectFields ? { byTag: new Map(this.sharedSchemas(project).map(source => [this.C.noteTag(source.id), source])) } : undefined;
    }
    ratingValue(parsed) {
      const value = parsed?.headings.has(ratingFieldID) ? parsed.values[ratingFieldID] : "";
      return /^[1-5]$/.test(value) ? Number(value) : null;
    }
    async ratingFor(paper, loadedNotes) {
      if (!paper.isRegularItem()) return { note: null, rating: null };
      const notes = loadedNotes || await this.childNotes(paper);
      const matches = notes.filter(note => note && !note.deleted && note.isNote?.()
        && note.parentID === paper.id && note.libraryID === paper.libraryID
        && note.getTags().some(tag => tag.tag === sharedNoteTag));
      if (matches.length > 1) throw new Error("此文献有多份共享分析笔记，请先在 Zotero 中合并后再评分。");
      const note = matches[0] || null;
      const parsed = note ? this.C.parseNote(note.getNote(), this.Parser, [ratingField]) : null;
      return { note, rating: this.ratingValue(parsed) };
    }
    async saveRating(row, rating, expected) {
      const valid = value => value === null || (Number.isInteger(value) && value >= 1 && value <= 5);
      if (!valid(rating) || !valid(expected)) throw new Error("评分及原评分必须为空或 1–5 星。");
      if (!row || !Number.isInteger(row.id) || row.id <= 0 || typeof row.key !== "string" || !row.key
        || !Number.isInteger(row.libraryID) || !row.editable || !this.Z.Libraries.get(row.libraryID)?.editable) {
        throw new Error("此文献当前不能修改评分。");
      }
      const identity = { id: row.id, key: row.key, libraryID: row.libraryID };
      let saved;
      const touched = [];
      await this.Z.DB.executeTransaction(async () => {
        const paper = await this.Z.Items.getAsync(identity.id);
        if (!paper || paper.deleted || paper.key !== identity.key || paper.libraryID !== identity.libraryID) throw new Error("文献已删除或发生变化，请刷新后重试。");
        if (!paper.isRegularItem() || paper.parentID || !this.Z.Libraries.get(identity.libraryID)?.editable
          || (paper.isEditable && !paper.isEditable())) throw new Error("此文献当前不能修改评分。");
        const fresh = await this.ratingFor(paper);
        if (fresh.note?.isEditable && !fresh.note.isEditable()) throw new Error("共享分析笔记当前不可编辑。");
        if (fresh.rating !== expected) throw new Error("评分已在其他窗口或项目中修改，请刷新后重试。");
        if (fresh.rating === rating) { saved = fresh; return; }
        let note = fresh.note;
        const existing = !!note;
        if (!note) {
          note = new this.Z.Item("note"); note.libraryID = identity.libraryID; note.parentID = identity.id;
          note.addTag(sharedNoteTag);
        }
        const value = rating === null ? "" : String(rating);
        const html = existing ? this.C.updateNote(note.getNote(), ratingFieldID, value, this.Parser, [ratingField], [])
          : this.C.createNote("共享文献分析", { [ratingFieldID]: value }, [ratingField]);
        touched.push({ note, paper, existing });
        note.setNote(html); await note.save();
        const parsed = this.C.parseNote(note.getNote(), this.Parser, [ratingField]);
        saved = { note, rating: this.ratingValue(parsed) };
      }).catch(async error => {
        if (error.committed) { this.Z.logError?.(error); return; }
        await this.recoverRolledBackWrites(touched); throw error;
      });
      return saved;
    }
    excerptNote(paper, notes) {
      const matches = notes.filter(note => note && !note.deleted && note.isNote?.() && note.parentID === paper.id
        && note.libraryID === paper.libraryID && note.getTags().some(tag => tag.tag === excerptNoteTag));
      if (matches.length > 1) throw new Error("此文献有多份原文摘录笔记，请先在 Zotero 中核对并合并。");
      return matches[0] || null;
    }
    async changeExcerpts(row, change, readSaved = contents => [...contents.cards.values()]) {
      if (!row?.editable || !Number.isSafeInteger(row.id) || !Number.isSafeInteger(row.libraryID) || !row.key) throw new Error("此文献当前不能修改摘录。");
      const identity = { id: row.id, libraryID: row.libraryID, key: row.key };
      const touched = [];
      let result;
      await this.Z.DB.executeTransaction(async () => {
        const paper = await this.sourcePaper(identity);
        if (paper.parentID || !paper.isRegularItem() || !this.Z.Libraries.get(identity.libraryID)?.editable
          || (paper.isEditable && !paper.isEditable())) throw new Error("此文献当前不能修改摘录。");
        let note = this.excerptNote(paper, await this.childNotes(paper));
        if (note?.isEditable && !note.isEditable()) throw new Error("原文摘录笔记当前不可编辑。");
        const originalHTML = note?.getNote();
        let contents = new ExcerptNote(this, note);
        await change(contents, paper);
        if (contents.dirty) {
          if (note && note.getNote() !== originalHTML) throw new Error("笔记已在其他窗口修改，请刷新后重试。");
          const existing = !!note;
          if (!note) {
            note = new this.Z.Item("note");
            note.libraryID = paper.libraryID;
            note.parentID = paper.id;
            note.addTag(excerptNoteTag);
          }
          touched.push({ note, paper, existing });
          note.setNote(contents.doc.body.innerHTML);
          await note.save();
          contents = new ExcerptNote(this, note);
        }
        result = readSaved(contents);
      }).catch(async error => {
        if (error.committed) { this.Z.logError?.(error); return; }
        await this.recoverRolledBackWrites(touched);
        throw error;
      });
      return result;
    }
    async saveReadingMarkdown(row, markdown, expected) {
      if (typeof markdown !== "string" || typeof expected !== "string") throw new Error("阅读笔记正文格式无效。");
      if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(markdown)) throw new Error("正文包含 Zotero 无法保存的控制字符，请移除后重试。");
      return this.changeExcerpts(row, (contents, paper) => contents.setReadingMarkdown(paper, markdown, expected),
        contents => contents.readingSection().markdown);
    }
    async excerptPDFs(paper) {
      await this.Z.Items.loadDataTypes([paper], ["childItems"]);
      const files = await this.Z.Items.getAsync(paper.getAttachments());
      return files.filter(att => att && !att.deleted && att.parentID === paper.id && att.libraryID === paper.libraryID
        && att.attachmentContentType === "application/pdf");
    }
    async excerptAnnotations(attachment) {
      await this.Z.Items.loadDataTypes([attachment], ["childItems"]);
      const annotations = attachment.getAnnotations().filter(a => !a.deleted && a.parentID === attachment.id
        && a.libraryID === attachment.libraryID);
      await this.Z.Items.loadDataTypes(annotations, ["annotation", "annotationDeferred"]);
      return annotations;
    }
    addNativeExcerpt(contents, paper, attachment, annotation) {
      if (!annotation || !["highlight", "underline"].includes(annotation.annotationType) || !normalizedText(annotation.annotationText)) {
        throw new Error("选中的文字高亮或下划线已变化，请刷新后重新勾选。");
      }
      const position = pdfPosition(annotation.annotationPosition);
      return contents.add(paper, { text: normalizedText(annotation.annotationText), comment: this.htmlText(annotation.annotationComment || ""),
        source: "annotation", attachmentKey: attachment.key, annotationKey: annotation.key,
        pageIndex: position?.pageIndex ?? null, pageLabel: annotation.annotationPageLabel || "", position });
    }
    async addAnnotationExcerpts(row, selected) {
      if (!Array.isArray(selected) || !selected.length) throw new Error("请先勾选本篇论文的文字高亮或下划线。");
      const keys = selected.map(item => ({ attachmentKey: item.attachmentKey, annotationKey: item.key }));
      return this.changeExcerpts(row, async (contents, paper) => {
        const attachments = await this.excerptPDFs(paper), byKey = new Map();
        for (const { attachmentKey, annotationKey } of keys) {
          const att = attachments.find(file => file.key === attachmentKey);
          if (!att || !annotationKey) throw new Error("选中的批注不在这篇论文的 PDF 中，请刷新后重试。");
          if (!byKey.has(att.key)) byKey.set(att.key, new Map((await this.excerptAnnotations(att)).map(a => [a.key, a])));
          this.addNativeExcerpt(contents, paper, att, byKey.get(att.key).get(annotationKey));
        }
      });
    }
    async addReaderExcerpt(attachmentID, selection) {
      const text = normalizedText(selection?.text);
      const position = pdfPosition(selection?.position);
      const index = position?.pageIndex ?? selection?.pageIndex;
      if (!text || !pageNumber(index) || (selection.pageIndex != null && selection.pageIndex !== index)) throw new Error("请在 PDF 中重新选中要摘录的文字。");
      const pageLabel = normalizedText(selection.pageLabel);
      const attachment = await this.Z.Items.getAsync(attachmentID);
      if (!attachment?.parentID || attachment.deleted || attachment.attachmentContentType !== "application/pdf") throw new Error("请先将 PDF 归入文献条目后再收藏摘录。");
      const paper = await this.Z.Items.getAsync(attachment.parentID);
      if (!paper || paper.deleted || !paper.isRegularItem() || paper.libraryID !== attachment.libraryID) throw new Error("找不到此 PDF 对应的文献条目。");
      const attachmentKey = attachment.key;
      const row = { id: paper.id, libraryID: paper.libraryID, key: paper.key, editable: true };
      let added = false;
      const excerpts = await this.changeExcerpts(row, async (contents, fresh) => {
        const files = await this.excerptPDFs(fresh);
        if (!files.some(file => file.key === attachmentKey && file.id === attachmentID)) throw new Error("PDF 附件已变化，请重新选中原句。");
        added = contents.add(fresh, { text, comment: "", source: "selection", attachmentKey,
          annotationKey: "", pageIndex: index, pageLabel, position });
      });
      return { row, excerpts, added };
    }
    async addManualExcerpt(row, draft) {
      const text = normalizedText(draft?.text), url = normalizedText(draft?.url);
      const explicitKey = draft?.attachmentKey || "";
      const chosenKey = explicitKey || row?.attachmentKey || "";
      const suppliedPage = String(draft?.page ?? "").trim();
      let index = null;
      if (suppliedPage) {
        if (!/^\d+$/.test(suppliedPage) || !pageNumber(Number(suppliedPage) - 1)) throw new Error("PDF 页码应为从 1 开始的整数。");
        index = Number(suppliedPage) - 1;
      }
      return this.changeExcerpts(row, async (contents, paper) => {
        const files = await this.excerptPDFs(paper);
        let attachment = files.find(file => file.key === chosenKey);
        if (url) {
          const URLClass = this.mainWindow()?.URL || root.URL;
          let link;
          try { link = new URLClass(url); } catch (_) { throw new Error("无法识别此 Zotero 原文链接。"); }
          const lib = this.Z.Libraries.get(paper.libraryID);
          attachment = files.find(file => this.C.pdfLink(lib, file.key) === url.split(/[?#]/, 1)[0]);
          if (!attachment) throw new Error("这条原文链接不属于当前文献的 PDF 附件。");
          if (link.searchParams.has("annotation")) {
            const key = link.searchParams.get("annotation");
            const annotation = (await this.excerptAnnotations(attachment)).find(a => a.key === key);
            this.addNativeExcerpt(contents, paper, attachment, annotation);
            return;
          }
          if (link.searchParams.has("page")) {
            const page = link.searchParams.get("page");
            if (!/^\d+$/.test(page) || !pageNumber(Number(page) - 1)) throw new Error("原文链接的 PDF 页码无效。");
            index = Number(page) - 1;
          }
        } else if (chosenKey && !attachment && (explicitKey || index !== null)) {
          throw new Error("此文献的 PDF 已变化，请重新选择附件。");
        }
        if (!text) throw new Error("请先粘贴要收藏的原句。");
        if (!attachment && index !== null) throw new Error("这篇文献没有可关联该页码的 PDF。");
        contents.add(paper, { text, comment: "", source: "manual", attachmentKey: attachment?.key || "",
          annotationKey: "", pageIndex: index, pageLabel: index !== null ? String(index + 1) : "", position: null });
      });
    }
    updateExcerptComment(row, id, comment, expectedComment) {
      if (typeof comment !== "string" || typeof expectedComment !== "string") throw new Error("摘录批注格式无效。");
      return this.changeExcerpts(row, contents => contents.edit(id, normalizedText(comment), expectedComment));
    }
    removeExcerpt(row, card) {
      const snapshot = { id: card?.id, text: card?.text, comment: card?.comment };
      return this.changeExcerpts(row, contents => contents.remove(snapshot));
    }
    async openExcerpt(row, card) {
      const paper = await this.sourcePaper(row);
      const attachments = await this.excerptPDFs(paper);
      if (!card.attachmentKey) {
        if (!attachments.length) return this.selectItem(paper.id);
        const win = this.mainWindow();
        await this.Z.Reader.open(attachments[0].id, undefined, { window: win });
        win?.focus();
        return;
      }
      const att = attachments.find(file => file.key === card.attachmentKey);
      if (!att) throw new Error("摘录的 PDF 已移除或转移，原句仍保存在此文献中。");
      let location;
      if (card.annotationKey) {
        const annotation = (await this.excerptAnnotations(att)).find(a => a.key === card.annotationKey);
        if (annotation) location = { annotationID: annotation.key };
      }
      if (!location) {
        const position = pdfPosition(card.position);
        if (position?.rects?.length) location = { position };
        else if (pageNumber(card.pageIndex)) location = { pageIndex: card.pageIndex };
      }
      const win = this.mainWindow();
      await this.Z.Reader.open(att.id, location, { window: win });
      win?.focus();
    }
    async sharedNoteFor(paper, project, loadedNotes, context) {
      const ownFields = (project.fields || this.C.FIELDS).filter(field => field.id !== ratingFieldID);
      if (paper.libraryID !== project.libraryID) throw new Error("文献不属于当前文献库，请刷新后重试。");
      if (!paper.isRegularItem()) return { note: null, values: this.C.blankValues(ownFields),
        highlights: Object.fromEntries(ownFields.map(field => [field.id, []])), sharedEntries: {}, rating: null };
      const sources = this.sharedSchemas(project, context), definitions = new Map(), bindings = new Map();
      for (const source of sources) for (const field of source.fields) {
        const id = source.fieldIDs[field.id];
        if (bindings.has(field.id) && bindings.get(field.id) !== id) throw new Error("共享字段映射冲突，请重新核对项目字段。");
        bindings.set(field.id, id);
        const prior = definitions.get(id);
        definitions.set(id, { ...field, id, aliases: [...new Set([...(prior?.aliases || []), ...(field.aliases || []),
          ...(prior ? [prior.label] : [])])] });
      }
      for (const field of ownFields) {
        const id = bindings.get(field.id) || this.sharedFieldID(project, field.id);
        bindings.set(field.id, id);
        const prior = definitions.get(id);
        definitions.set(id, { ...field, id, aliases: [...new Set([...(prior?.aliases || []), ...(field.aliases || []),
          ...(prior ? [prior.label] : [])])] });
      }
      const sharedFields = [...definitions.values()];
      const notes = (loadedNotes || await this.childNotes(paper)).filter(note => note && !note.deleted
        && note.parentID === paper.id && note.libraryID === paper.libraryID && note.isNote?.());
      const tagged = notes.map(note => ({ note, tags: new Set(note.getTags().map(tag => tag.tag)) }));
      const canonical = tagged.filter(record => record.tags.has(sharedNoteTag));
      if (canonical.length > 1) throw new Error("此文献有多份共享分析笔记，请先在 Zotero 中合并后再编辑。");
      const note = canonical[0]?.note || null;
      const parsed = note ? this.C.parseNote(note.getNote(), this.Parser, [...sharedFields, ratingField]) : null;
      const canonicalEntries = new Map();
      if (parsed) for (const [rawID, heading] of parsed.headings) {
        if (rawID === ratingFieldID) continue;
        const id = bindings.get(rawID) || rawID;
        if (canonicalEntries.has(id)) throw new Error("共享笔记中有多个分区对应同一字段，请先核对并合并。");
        canonicalEntries.set(id, { value: parsed.values[rawID], highlights: parsed.highlights[rawID] || [] });
        heading.setAttribute("data-plm-field", id);
      }
      const legacy = new Map();
      const byTag = new Map(sources.map(source => [this.C.noteTag(source.id), source]));
      for (const record of tagged) {
        if (record.tags.has(sharedNoteTag)) continue;
        const markers = [...record.tags].filter(tag => typeof tag === "string" && tag.startsWith(this.C.NOTE_PREFIX));
        if (markers.length !== 1) continue;
        const source = byTag.get(markers[0]);
        if (!source) continue;
        const old = this.C.parseNote(record.note.getNote(), this.Parser, source.fields);
        for (const rawID of old.headings.keys()) {
          const id = source.fieldIDs[rawID] || bindings.get(rawID) || rawID;
          if (!definitions.has(id) || !old.values[rawID]?.trim() || canonicalEntries.has(id)) continue;
          if (!legacy.has(id)) legacy.set(id, []);
          legacy.get(id).push({ value: old.values[rawID], highlights: old.highlights[rawID] || [],
            projectID: source.id, projectName: source.name, projectPath: source.path || source.name, noteKey: record.note.key });
        }
      }
      const ids = new Set([...definitions.keys(), ...canonicalEntries.keys()]);
      const resolved = new Map([...ids].map(id => {
        if (canonicalEntries.has(id)) return [id, canonicalEntries.get(id)];
        const versions = legacy.get(id) || [];
        const variants = new Set(versions.map(version => JSON.stringify([version.value, version.highlights])));
        return [id, variants.size > 1 ? { value: "", highlights: [], versions }
          : { value: versions[0]?.value || "", highlights: versions[0]?.highlights || [] }];
      }));
      const sharedEntries = Object.fromEntries([...resolved, ...[...bindings].map(([rawID, id]) => [rawID, resolved.get(id)])]);
      return { note, sharedFields, sharedFieldIDs: Object.fromEntries(bindings), sharedHTML: parsed?.doc.body.innerHTML, sharedEntries,
        rating: this.ratingValue(parsed),
        values: Object.fromEntries(ownFields.map(field => [field.id, sharedEntries[field.id]?.value || ""])),
        highlights: Object.fromEntries(ownFields.map(field => [field.id, sharedEntries[field.id]?.highlights || []])) };
    }
    async noteFor(paper, project, loadedNotes, context) {
      if (this.sharedProjectFields) return this.sharedNoteFor(paper, project, loadedNotes, context);
      const fields = project.fields || this.C.FIELDS;
      if (!paper.isRegularItem()) return { note: null, values: this.C.blankValues(fields), highlights: Object.fromEntries(fields.map(field => [field.id, []])) };
      const notes = loadedNotes || await this.childNotes(paper);
      const marker = this.C.noteTag(project.id);
      const matches = notes.filter(n => n && !n.deleted && n.parentID === paper.id &&
        n.libraryID === project.libraryID && n.getTags().some(t => t.tag === marker));
      if (matches.length > 1) throw new Error("此文献有多份同项目笔记，请在 Zotero 中合并后再编辑。");
      const note = matches[0] || null;
      const parsed = note ? this.C.parseNote(note.getNote(), this.Parser, fields) : null;
      return { note, values: parsed?.values || this.C.blankValues(fields),
        highlights: parsed?.highlights || Object.fromEntries(fields.map(field => [field.id, []])) };
    }
    async relatedAnalysesFor(paper, project, context) {
      if (!context || !paper.isRegularItem() || paper.deleted || paper.libraryID !== project.libraryID) return [];
      const key = this.paperIdentity(paper);
      if (!context.analyses.has(key)) context.analyses.set(key, (async () => {
        const notes = await this.childNotes(paper, context.notes), byProject = new Map();
        for (const note of notes) {
          try {
            if (!note || note.deleted || note.parentID !== paper.id || note.libraryID !== paper.libraryID || !note.isNote?.()) continue;
            const markers = new Set(note.getTags().map(tag => tag?.tag)
              .filter(tag => typeof tag === "string" && tag.startsWith(this.C.NOTE_PREFIX)));
            // An identical duplicated tag is harmless; two different project
            // markers cannot establish which project owns this child note.
            if (markers.size !== 1) continue;
            const source = context.byTag.get(markers.values().next().value);
            if (!source || source.libraryID !== paper.libraryID || source.collection.deleted) continue;
            if (!byProject.has(source.id)) byProject.set(source.id, { source, notes: [] });
            byProject.get(source.id).notes.push(note);
          } catch (_) { /* A broken unrelated child must not hide local analysis. */ }
        }
        const analyses = [];
        for (const { source, notes: matches } of byProject.values()) {
          if (matches.length !== 1) continue;
          try {
            const html = matches[0].getNote();
            if (typeof html !== "string") continue;
            const parsed = this.C.parseNote(html, this.Parser, source.fields);
            if (!parsed.headings.size) continue;
            analyses.push({ projectID: source.id, projectName: source.name, projectPath: source.path || source.name,
              fields: source.fields, values: parsed.values, highlights: parsed.highlights });
          } catch (_) { /* Ambiguous or malformed sections are never guessed. */ }
        }
        return analyses;
      })().catch(() => []));
      // Every row receives its own read-only display snapshot, never another
      // project's mutable table values or the schema resolver's original array.
      const analyses = await context.analyses.get(key);
      return JSON.parse(JSON.stringify(analyses.filter(source => source.projectID !== project.id)));
    }
    info(paper, library) {
      const field = name => { try { return paper.getField(name) || ""; } catch (_) { return ""; } };
      const creators = paper.isRegularItem() ? paper.getCreators().filter(c => {
        if (c.creatorType) return c.creatorType === "author";
        if (typeof c.creatorTypeID === "number") return c.creatorTypeID === this.Z.CreatorTypes?.getID("author");
        return true;
      }) : [];
      const displayCreators = creators.length ? creators : paper.isRegularItem() ? paper.getCreators() : [];
      const names = displayCreators
        .map(c => c.lastName || c.name || "").filter(Boolean);
      const authors = names.length > 2 ? `${names[0]} 等` : names.join("、");
      let citekey = field("citationKey");
      try { citekey ||= this.Z.BetterBibTeX?.KeyManager?.get(paper.id)?.citationKey || ""; } catch (_) {}
      citekey ||= (field("extra").match(/^Citation Key:\s*(\S+)/im) || [])[1] || paper.key;
      const year = (field("date").match(/\b(?:1|2)\d{3}\b/) || [])[0] || "";
      const textField = name => {
        try { const value = paper.getField(name); return value == null || value === false ? "" : String(value); }
        catch (_) { return ""; }
      };
      const metadata = Object.fromEntries(["title", "date", "DOI", "url", "abstractNote", "volume", "issue", "pages",
        "publisher", "place", "language", "ISBN", "ISSN", "accessDate", "dateAdded", "dateModified", "extra", "citationKey"]
        .map(name => [name, textField(name)]));
      metadata.creators = displayCreators.map(creator => {
        if (creator.name) return String(creator.name);
        if (creator.fieldMode === 1) return String(creator.lastName || creator.firstName || "");
        return [creator.firstName, creator.lastName].filter(Boolean).map(String).join(" ");
      }).filter(Boolean).join("、");
      metadata.year = year;
      metadata.citationKey = String(citekey ?? "");
      metadata.publicationTitle = ["publicationTitle", "proceedingsTitle", "bookTitle", "websiteTitle"]
        .map(textField).find(value => value.trim()) || "";
      metadata.ranking = "";
      metadata.itemType = "";
      for (const getType of [() => this.Z.ItemTypes?.getLocalizedString?.(paper.itemTypeID),
        () => this.Z.ItemTypes?.getName?.(paper.itemTypeID), () => paper.itemType]) {
        try { const value = getType(); if (value) { metadata.itemType = String(value); break; } }
        catch (_) { /* Item type helpers vary between Zotero versions. */ }
      }
      return { id: paper.id, key: paper.key, libraryID: paper.libraryID,
        title: (paper.getDisplayTitle ? paper.getDisplayTitle() : field("title")) || "未命名文献",
        authors, year, citekey, tags: paper.getTags().map(t => t.tag), metadata, rating: null,
        itemURL: this.C.itemLink(library, paper.key),
        editable: !!library.editable && paper.isRegularItem(), paper };
    }
    // Reload just the editable analysis and source identity for one background request.
    // Do not load annotations, private reading notes or excerpts into the job.
    async automationRow(project, identity) {
      const paper = await this.sourcePaper({ ...identity, libraryID: project.libraryID });
      if (!paper.isRegularItem() || paper.parentID || paper.isEditable?.() === false) return null;
      await this.Z.Items.loadDataTypes([paper], ["creators", "itemData", "tags", "childItems"]);
      const record = await this.noteFor(paper, project);
      if (record.note?.isEditable?.() === false) return null;
      const live = (await this.Z.Items.getAsync(paper.getAttachments())).filter(a => a && !a.deleted
        && a.libraryID === paper.libraryID && a.parentID === paper.id);
      const best = live.find(a => a.attachmentContentType === "application/pdf")
        || live.find(a => ["application/epub+zip", "text/html"].includes(a.attachmentContentType));
      const { id, key, libraryID, editable, title, authors, year } = this.info(paper, project.library);
      return { id, key, libraryID, editable, title, authors, year, projectID: project.id, attachmentID: best?.id,
        values: record.values, highlights: record.highlights, sharedEntries: record.sharedEntries };
    }
    async loadProject(project, recursive = true, context) {
      project = { ...project, fields: project.fields || this.C.FIELDS };
      const papers = await this.itemsFor(project, recursive);
      await this.Z.Items.loadDataTypes(papers, ["creators", "itemData", "tags", "childItems"]);
      const rows = [];
      for (const paper of papers) {
        const row = { ...this.info(paper, project.library), values: this.C.blankValues(project.fields), highlights: {}, annotations: [],
          noteKey: null, noteURL: "", noteError: "", pdfURL: "", attachmentID: null, attachmentKey: "", relatedAnalyses: [] };
        const attachments = paper.isAttachment() ? [paper] : await this.Z.Items.getAsync(paper.getAttachments());
        const live = attachments.filter(a => a && !a.deleted);
        await this.Z.Items.loadDataTypes(live, ["childItems"]);
        const pdfs = live.filter(att => att.attachmentContentType === "application/pdf" && att.libraryID === paper.libraryID
          && (att.id === paper.id || att.parentID === paper.id));
        row.excerptPDFs = pdfs.map(att => ({ key: att.key, title: att.getField("title") || att.attachmentFilename || `PDF · ${att.key}` }));
        const pdf = pdfs[0];
        const best = pdf || live.find(a => ["application/epub+zip", "text/html"].includes(a.attachmentContentType));
        if (best) {
          row.attachmentID = best.id;
          row.attachmentKey = pdf?.key || "";
          row.pdfURL = this.C.pdfLink(project.library, best.key);
        }
        for (const att of live) {
          if (!att.isFileAttachment()) continue;
          const anns = att.getAnnotations().filter(a => !a.deleted);
          await this.Z.Items.loadDataTypes(anns, ["annotation", "annotationDeferred"]);
          for (const a of anns) row.annotations.push({ key: a.key, attachmentID: att.id, attachmentKey: att.key,
            type: a.annotationType, isPDF: att.attachmentContentType === "application/pdf", pageIndex: pdfPosition(a.annotationPosition)?.pageIndex ?? null,
            text: a.annotationText || "", comment: this.htmlText(a.annotationComment || ""),
            page: a.annotationPageLabel || "", color: a.annotationColor || "#999999",
            sortIndex: a.annotationSortIndex || "", url: this.C.pdfLink(project.library, att.key, a.key) });
        }
        row.annotations.sort((a, b) => a.attachmentID - b.attachmentID || a.sortIndex.localeCompare(b.sortIndex));
        row.excerpts = [];
        row.excerptError = "";
        row.readingMarkdown = "";
        row.readingMarkdownError = "";
        try {
          const notes = await this.childNotes(paper, context?.notes);
          try {
            const note = this.excerptNote(paper, notes);
            if (note) {
              const contents = new ExcerptNote(this, note);
              row.excerpts = [...contents.cards.values()];
              try { row.readingMarkdown = contents.readingSection().markdown; }
              catch (error) { row.readingMarkdownError = error.message; }
            }
          } catch (error) { row.excerptError = row.readingMarkdownError = error.message; }
          const record = await this.noteFor(paper, project, notes, context);
          row.values = record.values;
          row.highlights = record.highlights;
          row.rating = record.rating === undefined ? (await this.ratingFor(paper, notes)).rating : record.rating;
          row.metadata.ranking = row.rating === null ? "" : String(row.rating);
          if (record.sharedEntries) row.sharedEntries = record.sharedEntries;
          row.noteKey = record.note?.key || null;
          row.noteURL = row.noteKey ? this.C.itemLink(project.library, row.noteKey) : "";
        } catch (e) { row.noteError = e.message; row.editable = false; }
        if (!this.sharedProjectFields) row.relatedAnalyses = await this.relatedAnalysesFor(paper, project, context);
        rows.push(row);
      }
      return rows;
    }
    async loadProjects(projects, recursiveByID = {}, fieldsForProject) {
      if (!Array.isArray(projects) || !recursiveByID || typeof recursiveByID !== "object" || Array.isArray(recursiveByID)
        || (fieldsForProject !== undefined && typeof fieldsForProject !== "function")) {
        throw new Error("项目选择或分类范围无效，请重新选择分类。");
      }
      const available = new Map(this.projects().map(project => [project.id, project])), seen = new Set();
      // Validate and snapshot every selected schema before the first async read.
      const snapshots = projects.map(project => {
        if (!project || typeof project.id !== "string" || !project.id) throw new Error("所选项目无效，请重新选择分类。");
        if (seen.has(project.id)) throw new Error("同一项目被重复选择，请移除重复分类。");
        seen.add(project.id);
        const live = available.get(project.id);
        if (!live || live.libraryID !== project.libraryID || live.collectionKey !== project.collectionKey || live.collection.deleted) {
          throw new Error("部分所选项目已变化或不存在，请重新选择分类。");
        }
        const fields = project.fields || this.C.FIELDS;
        if (!Array.isArray(fields)) throw new Error("所选项目的字段配置无效，请重新打开项目。");
        return { project: { ...project, ...live, fields: JSON.parse(JSON.stringify(fields)) },
          recursive: recursiveByID[project.id] !== false };
      });
      const context = { notes: new Map(), analyses: new Map(), byTag: new Map() };
      const selected = new Map(snapshots.map(snapshot => [snapshot.project.id, snapshot.project]));
      // Snapshot related schemas once, before reading papers. Tags then locate
      // available projects directly instead of scanning every project per row.
      for (const live of available.values()) {
        if (live.collection.deleted) continue;
        try {
          const fields = selected.get(live.id)?.fields || (this.sharedProjectFields ? this.sharedProjectFields(live)
            : fieldsForProject ? fieldsForProject(live) : this.C.FIELDS);
          if (!Array.isArray(fields)) continue;
          context.byTag.set(this.C.noteTag(live.id), this.sharedProjectFields ? this.sharedSchema(live, fields)
            : { ...live, fields: JSON.parse(JSON.stringify(fields)) });
        } catch (_) { /* An unavailable related schema does not block local rows. */ }
      }
      const rows = [];
      for (const { project, recursive } of snapshots) {
        if (project.collection.deleted) throw new Error("部分所选项目已变化或不存在，请重新选择分类。");
        const loaded = await this.loadProject(project, recursive, context);
        for (const row of loaded) rows.push({ ...row, relatedAnalyses: row.relatedAnalyses || [], projectID: project.id, projectName: project.name, project });
      }
      return rows;
    }
    htmlText(html) {
      const doc = new this.Parser().parseFromString(`<html><body>${html}</body></html>`, "text/html");
      return [...doc.body.childNodes].map(this.C.plainNode).join("").trim();
    }
    async saveField(project, row, fieldID, value, expected, options = {}) {
      return this.saveFields(project, row, { [fieldID]: value }, { [fieldID]: expected }, {
        highlights: options.highlights === undefined ? undefined : { [fieldID]: options.highlights },
        expectedHighlights: options.expectedHighlights === undefined ? undefined : { [fieldID]: options.expectedHighlights },
        resolveShared: options.resolveShared,
      });
    }
    // Capture formatting along with text before awaiting the transaction. A
    // highlight-only edit must conflict just like a concurrent text edit.
    formattingSnapshot(row, entries, expected, options = {}) {
      if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("高亮保存选项无效。");
      const desired = Object.create(null), originals = Object.create(null);
      for (const name of ["highlights", "expectedHighlights"]) {
        if (options[name] !== undefined && (!options[name] || typeof options[name] !== "object" || Array.isArray(options[name]))) {
          throw new Error("高亮字段格式无效。");
        }
        if (options[name] && Object.keys(options[name]).some(id => !entries.some(([fieldID]) => fieldID === id))) {
          throw new Error("高亮包含未选择的字段。");
        }
      }
      for (const [id, value] of entries) {
        if (options.highlights && Object.prototype.hasOwnProperty.call(options.highlights, id)) {
          desired[id] = this.C.normalizeHighlights(value, options.highlights[id]);
        }
        if (options.expectedHighlights && Object.prototype.hasOwnProperty.call(options.expectedHighlights, id)) {
          originals[id] = this.C.normalizeHighlights(expected[id], options.expectedHighlights[id]);
        } else if (row.highlights && typeof row.highlights === "object") {
          originals[id] = this.C.normalizeHighlights(expected[id], row.highlights[id] || []);
        }
      }
      return { desired, originals };
    }
    formattingConflicts(fresh, formatting) {
      return Object.entries(formatting.originals).some(([id, ranges]) =>
        JSON.stringify(fresh.highlights[id] || []) !== JSON.stringify(ranges));
    }
    trimmedHighlights(value, ranges) {
      const left = value.length - value.trimStart().length, text = value.trim();
      return this.C.normalizeHighlights(text, ranges.map(range => ({ ...range,
        start: Math.max(0, range.start - left), end: Math.min(text.length, range.end - left),
      })).filter(range => range.start < range.end));
    }
    changedFields(entries, originals, fresh, formatting) {
      return entries.filter(([id, value]) => value.trim() !== originals[id].trim()
        || (Object.prototype.hasOwnProperty.call(formatting.desired, id)
          && JSON.stringify(this.trimmedHighlights(value, formatting.desired[id])) !== JSON.stringify(fresh.highlights[id] || [])));
    }
    sharedVersionSignature(versions) {
      if (!Array.isArray(versions) || !versions.length) throw new Error("请选择并核对需要解决的共享分析版本。");
      const snapshot = versions.map(version => {
        if (!version || typeof version.value !== "string" || typeof version.projectID !== "string" || !version.projectID) {
          throw new Error("共享分析版本格式无效，请刷新后重试。");
        }
        return JSON.stringify([version.projectID, version.noteKey || "", version.value,
          this.C.normalizeHighlights(version.value, version.highlights || [])]);
      }).sort();
      return JSON.stringify(snapshot);
    }
    sharedChangedFields(entries, originals, fresh, formatting, resolution) {
      let changed = this.changedFields(entries, originals, fresh, formatting);
      if (!this.sharedProjectFields) return changed;
      if (new Set(entries.map(([id]) => fresh.sharedFieldIDs[id] || id)).size !== entries.length) throw new Error("多个输入字段对应同一共享字段，请先合并后再保存。");
      if (resolution !== undefined) {
        const versions = fresh.sharedEntries[entries[0][0]]?.versions;
        if (entries.length !== 1 || !versions || this.sharedVersionSignature(versions) !== resolution) {
          throw new Error("共享分析的旧版本已变化，请刷新后重新核对并选择。");
        }
        // Explicitly choosing blank still creates an authoritative tombstone.
        changed = entries;
      }
      if (changed.some(([id]) => fresh.sharedEntries[id]?.versions) && resolution === undefined) {
        throw new Error("此字段存在不同的旧项目分析，请先核对并选择一个共享版本，再继续填写。");
      }
      return changed;
    }
    changedNoteHTML(project, fresh, changed, formatting) {
      const fields = this.sharedProjectFields ? fresh.sharedFields : project.fields;
      const targetID = id => this.sharedProjectFields ? fresh.sharedFieldIDs[id] || id : id;
      const highlights = Object.fromEntries(changed.map(([id, value]) => [targetID(id), this.sharedProjectFields
        && !Object.prototype.hasOwnProperty.call(formatting.desired, id)
        ? this.C.rebaseHighlights(fresh.values[id] || "", value, fresh.highlights[id] || []) : formatting.desired[id]]));
      if (fresh.note) {
        let html = this.sharedProjectFields ? fresh.sharedHTML : fresh.note.getNote();
        for (const [id, value] of changed) html = this.C.updateNote(html, targetID(id), value, this.Parser, fields, highlights[targetID(id)]);
        return html;
      }
      const selected = new Set(changed.map(([id]) => targetID(id)));
      const createFields = this.sharedProjectFields ? fields.filter(field => selected.has(field.id)) : fields;
      const values = Object.fromEntries(changed.map(([id, value]) => [targetID(id), value]));
      return this.C.createNote(this.sharedProjectFields ? "共享文献分析" : project.name, values, createFields, highlights);
    }
    async saveFields(project, row, changes, expected, options = {}) {
      if (row?.projectID !== undefined && row.projectID !== project?.id) {
        throw new Error("文献行属于另一个项目，已阻止写入。请重新选择正确项目。");
      }
      const fields = (project.fields || this.C.FIELDS).map(f => ({ ...f, aliases: [...(f.aliases || [])] }));
      const entries = Object.entries(changes);
      if (!entries.length) throw new Error("请先选择需要写入的字段。");
      for (const [id, value] of entries) {
        const field = this.C.fieldByID(id, fields);
        if (id === ratingFieldID) throw new Error("用户评分不能通过分析字段修改。");
        if (!field || field.archived) throw new Error("未知或已移除的分析字段。");
        if (typeof value !== "string" || typeof expected[id] !== "string") throw new Error("字段内容或原值格式不正确。");
      }
      const originals = Object.fromEntries(entries.map(([id]) => [id, expected[id]]));
      const formatting = this.formattingSnapshot(row, entries, originals, options);
      if (this.sharedProjectFields && options.resolveShared !== undefined && entries.length !== 1) throw new Error("请逐个核对共享分析冲突字段。");
      const resolution = this.sharedProjectFields && options.resolveShared !== undefined ? this.sharedVersionSignature(options.resolveShared) : undefined;
      project = { ...project, fields };
      const sharedContext = this.sharedContext(project);
      if (!row.editable || !this.Z.Libraries.get(project.libraryID)?.editable) throw new Error("此文献不能编辑项目笔记。");
      let saved;
      const touched = [];
      await this.Z.DB.executeTransaction(async () => {
        const paper = await this.Z.Items.getAsync(row.id);
        if (!paper || paper.deleted || paper.libraryID !== project.libraryID || paper.key !== row.key) {
          throw new Error("文献已删除或发生变化，请刷新后重试。");
        }
        if (paper.isEditable && !paper.isEditable()) throw new Error("此文献当前不可编辑。");
        if (this.sharedProjectFields && (!paper.isRegularItem() || paper.parentID || !this.Z.Libraries.get(project.libraryID)?.editable)) throw new Error("此文献当前不能编辑共享分析。");
        const fresh = await this.noteFor(paper, project, undefined, sharedContext);
        if (this.sharedProjectFields && fresh.note?.isEditable && !fresh.note.isEditable()) throw new Error("共享分析笔记当前不可编辑。");
        if (entries.some(([id]) => fresh.values[id] !== originals[id]) || this.formattingConflicts(fresh, formatting)) {
          throw new Error("选中的字段或高亮已在其他窗口或设备中修改。请保留草稿，关闭预览并刷新后核对。");
        }
        const changed = this.sharedChangedFields(entries, originals, fresh, formatting, resolution);
        if (!changed.length) { saved = fresh; return; }
        let note = fresh.note;
        const existing = !!note;
        if (!note) {
          note = new this.Z.Item("note");
          note.libraryID = project.libraryID;
          note.parentID = paper.id;
          note.addTag(this.sharedProjectFields ? sharedNoteTag : this.C.noteTag(project.id));
          touched.push({ note, paper, existing });
          note.setNote(this.changedNoteHTML(project, fresh, changed, formatting));
        } else {
          const html = this.changedNoteHTML(project, fresh, changed, formatting);
          touched.push({ note, paper, existing });
          note.setNote(html);
        }
        await note.save();
        if (this.sharedProjectFields) saved = await this.noteFor(paper, project, undefined, sharedContext);
        else {
          const parsed = this.C.parseNote(note.getNote(), this.Parser, fields);
          saved = { note, values: parsed.values, highlights: parsed.highlights };
        }
      }).catch(async error => {
        if (error.committed) { this.Z.logError?.(error); return; }
        await this.recoverRolledBackWrites(touched);
        throw error;
      });
      return saved;
    }
    async recoverRolledBackWrites(touched) {
      const reload = async (item, types) => {
        if (typeof item.reload === "function") await item.reload(types, true);
        else if (typeof this.Z.Items.reload === "function") await this.Z.Items.reload([item.id], types, true);
        else this.Z.Items.unload?.(item.id);
      };
      for (const { note, existing } of touched) {
        if (!existing) continue;
        try { await reload(note, null); note._clearChanged?.(); }
        catch (recoveryError) { this.Z.logError?.(recoveryError); this.Z.Items.unload?.(note.id); }
      }
      for (const paper of new Set(touched.map(record => record.paper))) {
        try { await reload(paper, ["primaryData", "childItems"]); paper.clearBestAttachmentState?.(); }
        catch (recoveryError) { this.Z.logError?.(recoveryError); this.Z.Items.unload?.(paper.id); }
      }
    }
    async importRows(project, operations) {
      if (!project || typeof project.id !== "string" || !project.id || !Number.isInteger(project.libraryID)) {
        throw new Error("当前项目无效，请重新选择分类。");
      }
      if (!Array.isArray(operations) || !operations.length) throw new Error("请先选择需要导入的内容。");
      if (operations.length > 10000) throw new Error("一次最多导入 10000 篇文献，请分批导入。");
      const fields = (project.fields || this.C.FIELDS).map(f => ({ ...f, aliases: [...(f.aliases || [])] }));
      project = { ...project, fields };
      const sharedContext = this.sharedContext(project);
      const collectionID = project.collection?.id;
      const seenIDs = new Set(), seenKeys = new Set();
      let totalChars = 0;
      // Capture all caller-controlled data before the first await. Keep only the
      // original row reference in the result so the UI can refresh after commit.
      const snapshots = operations.map(operation => {
        const row = operation?.row;
        if (row?.projectID !== undefined && row.projectID !== project.id) {
          throw new Error("导入文献行属于另一个项目，已阻止本次写入。请重新选择正确项目。");
        }
        if (!row || !Number.isInteger(row.id) || row.id <= 0 || typeof row.key !== "string" || !row.key
          || row.libraryID !== project.libraryID || !row.editable) {
          throw new Error("导入包含不可编辑或不属于当前文献库的文献。");
        }
        const identity = { id: row.id, key: row.key, libraryID: row.libraryID };
        const key = `${identity.libraryID}:${identity.key}`;
        if (seenIDs.has(identity.id) || seenKeys.has(key)) throw new Error("同一文献在导入中出现多次，请先合并重复行。");
        seenIDs.add(identity.id); seenKeys.add(key);
        if (!operation.changes || typeof operation.changes !== "object" || Array.isArray(operation.changes)
          || !operation.expected || typeof operation.expected !== "object" || Array.isArray(operation.expected)) {
          throw new Error("导入字段或原值格式不正确，请重新解析表格。");
        }
        const entries = Object.entries(operation.changes);
        if (!entries.length || entries.length > 40) throw new Error("每篇文献请选择 1–40 个需要导入的字段。");
        const originals = Object.create(null);
        for (const [id, value] of entries) {
          const field = this.C.fieldByID(id, fields);
          if (id === ratingFieldID) throw new Error("用户评分不能通过分析字段导入。");
          if (!field || field.archived) throw new Error("导入包含未知或已移出的分析字段。");
          if (typeof value !== "string" || !Object.prototype.hasOwnProperty.call(operation.expected, id)
            || typeof operation.expected[id] !== "string") throw new Error("导入字段内容或原值格式不正确。");
          if (value.length > 200000) throw new Error("单个导入字段不能超过 200000 个字符，请拆分内容。");
          totalChars += value.length;
          if (totalChars > 10000000) throw new Error("导入内容过长，请分批导入。");
          originals[id] = operation.expected[id];
        }
        const formatting = this.formattingSnapshot(row, entries, originals, {
          highlights: operation.highlights, expectedHighlights: operation.expectedHighlights,
        });
        return { row, identity, entries, originals, formatting };
      });
      if (!this.Z.Libraries.get(project.libraryID)?.editable) throw new Error("当前文献库不能编辑项目笔记。");
      const records = [];
      const touched = [];
      let importedRows = 0, changedFields = 0;
      await this.Z.DB.executeTransaction(async () => {
        if (!this.Z.Libraries.get(project.libraryID)?.editable) throw new Error("当前文献库不能编辑项目笔记。");
        const collection = this.Z.Collections.getByLibrary(project.libraryID, true)
          .find(candidate => candidate.id === collectionID && candidate.key === project.collectionKey
            && candidate.libraryID === project.libraryID && !candidate.deleted);
        if (!collection || this.C.projectID(this.Z.Libraries.get(project.libraryID), collection.key) !== project.id) {
          throw new Error("当前项目分类已变化或不存在，请关闭预览并重新选择分类。");
        }
        const allowed = new Set((await this.itemsFor({ ...project, collection }, project.recursive !== false)).map(paper => paper.id));
        if (snapshots.some(snapshot => !allowed.has(snapshot.identity.id))) {
          throw new Error("当前项目文献范围已变化，部分文献已不在此分类中；本次没有导入，请关闭预览并刷新后核对。");
        }
        const staged = [];
        for (const snapshot of snapshots) {
          const { identity, entries, originals, formatting } = snapshot;
          const paper = await this.Z.Items.getAsync(identity.id);
          if (!paper || paper.deleted || paper.key !== identity.key || paper.libraryID !== identity.libraryID) {
            throw new Error("导入文献已删除或发生变化，请关闭预览并刷新后重试。");
          }
          if (!paper.isRegularItem() || paper.parentID || (paper.isEditable && !paper.isEditable())) {
            throw new Error("导入包含当前不可编辑的文献，请重新核对。");
          }
          const fresh = await this.noteFor(paper, project, undefined, sharedContext);
          if (fresh.note?.isEditable && !fresh.note.isEditable()) throw new Error("导入包含不可编辑的项目笔记。");
          if (entries.some(([id]) => fresh.values[id] !== originals[id]) || this.formattingConflicts(fresh, formatting)) {
            throw new Error("部分字段已在其他窗口或设备中修改，本次没有导入。请保留表格，关闭预览并刷新后核对。");
          }
          const changed = this.sharedChangedFields(entries, originals, fresh, formatting);
          let html = null;
          if (changed.length) {
            html = this.changedNoteHTML(project, fresh, changed, formatting);
            // Validate every resulting note before any Item object is changed.
            this.C.parseNote(html, this.Parser, fresh.sharedFields || fields);
          }
          staged.push({ ...snapshot, paper, fresh, changed, html });
        }
        // Zotero's transaction rolls back all writes if any subsequent save
        // fails. Do not call saveFields() here: every paper belongs to this one
        // shared transaction and all conflicts have already been checked.
        for (const stage of staged) {
          let { note, values, highlights, sharedEntries, rating } = stage.fresh;
          if (stage.changed.length) {
            const existing = !!note;
            if (!note) {
              note = new this.Z.Item("note");
              note.libraryID = project.libraryID;
              note.parentID = stage.paper.id;
              note.addTag(this.sharedProjectFields ? sharedNoteTag : this.C.noteTag(project.id));
            }
            touched.push({ note, paper: stage.paper, existing });
            note.setNote(stage.html);
            await note.save();
            if (this.sharedProjectFields) ({ values, highlights, sharedEntries, rating } = await this.noteFor(stage.paper, project, undefined, sharedContext));
            else {
              const parsed = this.C.parseNote(note.getNote(), this.Parser, fields);
              values = parsed.values; highlights = parsed.highlights;
            }
            importedRows++;
            changedFields += stage.changed.length;
          }
          records.push({ row: stage.row, note, values, highlights, ...(sharedEntries ? { sharedEntries, rating } : {}) });
        }
      }).catch(async error => {
        // Zotero marks errors raised after SQLite committed. The completed
        // writes are real, so keep the result and let the UI display them.
        if (error.committed) {
          this.Z.logError?.(error);
          return;
        }
        // SQLite rollback does not restore cached Item objects. New Items are
        // unloaded by Zotero's own rollback callback; reload existing notes and
        // parent childItems so later writes cannot persist phantom formatting.
        await this.recoverRolledBackWrites(touched);
        throw error;
      });
      return { records, importedRows, changedFields };
    }
    async sourcePaper(row) {
      const paper = await this.Z.Items.getAsync(row.id);
      if (!paper || paper.deleted || paper.key !== row.key || paper.libraryID !== row.libraryID) {
        throw new Error("文献已变化，请刷新后重试。");
      }
      return paper;
    }
    async pdfPages(attachment, extracted, checkCancelled) {
      const { text, extractedPages, totalPages } = extracted;
      if (!Number.isSafeInteger(totalPages) || totalPages <= 0 || extractedPages !== totalPages) return [];
      const parts = text.split("\f");
      const missing = totalPages - parts.length;
      let offset = 0;
      if (missing) {
        // Zotero trims its joined output, which can strip blank edge pages.
        // Verify the first nonblank physical page with bounded, single-page reads.
        if (missing < 0 || missing > 3) return [];
        for (; offset <= missing; offset++) {
          checkCancelled();
          const probe = await this.Z.PDFWorker.getFullText(attachment.id, [offset]);
          if (probe?.extractedPages !== 1 || probe.totalPages !== totalPages || typeof probe.text !== "string") return [];
          if (!probe.text.trim()) continue;
          if (probe.text.trim() !== parts[0].trim()) return [];
          break;
        }
        if (offset > missing) return [];
      }
      return parts.map((value, index) => ({ page: offset + index + 1, text: value.trim() }))
        .filter(page => page.text);
    }
    async paperSource(row, { mode = "indexed", maxChars = 60000, signal, pageReferences = false } = {}) {
      const checkCancelled = () => { if (signal?.aborted) throw new Error("已取消读取论文。"); };
      checkCancelled();
      const paper = await this.sourcePaper(row);
      await this.Z.Items.loadDataTypes([paper], ["itemData"]);
      const metadata = { title: row.title, authors: row.authors, year: row.year,
        abstract: paper.isRegularItem() ? this.htmlText(paper.getField("abstractNote") || "") : "" };
      const limit = Math.floor(Math.max(1000, Math.min(300000, Number(maxChars) || 60000)));
      let text = metadata.abstract;
      let label = "仅摘要";
      let warning = "";
      if (mode === "indexed") {
        let full = "";
        let partial = false;
        const attachment = row.attachmentID ? await this.Z.Items.getAsync(row.attachmentID) : null;
        if (attachment && !attachment.deleted && attachment.libraryID === paper.libraryID
          && (attachment.id === paper.id || attachment.parentID === paper.id)) {
          const fulltext = this.Z.FullText || this.Z.Fulltext;
          try {
            const cache = fulltext?.getItemCacheFile(attachment);
            if (cache?.exists()) {
              // Avoid unbounded reads for unusually large indexed files.
              full = await this.Z.File.getContentsAsync(cache.path, "utf-8", 2000000);
              if (cache.fileSize > 2000000) warning = "索引文本较大，仅读取前 2 MB。";
              label = "Zotero 已索引文本（可能为部分原文）";
              if (fulltext.getIndexedState) {
                try { partial = await fulltext.getIndexedState(attachment) === fulltext.INDEX_STATE_PARTIAL; } catch (_) { /* keep conservative label */ }
              }
            }
          } catch (_) { warning = "索引暂不可读取，本次尝试使用本地 PDF 或摘要。"; }
          if ((pageReferences || !full?.trim() || partial) && attachment.attachmentContentType === "application/pdf" && this.Z.PDFWorker?.getFullText) {
            checkCancelled();
            try {
              const modified = pageReferences ? await attachment.attachmentModificationTime : null;
              checkCancelled();
              const extracted = await this.Z.PDFWorker.getFullText(attachment.id, null);
              checkCancelled();
              const extractedText = typeof extracted === "string" ? extracted : extracted?.text;
              if (extractedText?.trim()) {
                full = extractedText; label = "本地 PDF 提取文本"; warning = "";
                if (Number.isFinite(modified) && typeof extracted !== "string") {
                  const pages = await this.pdfPages(attachment, extracted, checkCancelled).catch(() => []);
                  checkCancelled();
                  if (pages.length && modified === await attachment.attachmentModificationTime) {
                    checkCancelled();
                    const excerpt = pageExcerpt(pages, limit);
                    return { ...excerpt, label: "本地 PDF 分页文本", chars: excerpt.text.length,
                      warning: excerpt.truncated ? "文本超过上限，本次仅使用开头与结尾摘录。" : "",
                      paper: { ...metadata, abstract: metadata.abstract.slice(0, 6000) },
                      attachment: { id: attachment.id, key: attachment.key, libraryID: attachment.libraryID, modified } };
                  }
                }
              }
            } catch (_) { warning = "PDF 提取未完成，本次仅使用可读取的索引或摘要。"; }
          }
        }
        checkCancelled();
        if (full?.trim()) text = full;
        else {
          label = "仅摘要（原文文本不可用）";
          warning = "未获取到可用原文；本次只能依据摘要，不能代表通读全文。扫描版 PDF 需先完成 OCR。";
        }
      }
      if (!text?.trim()) throw new Error("没有可用的原文文本或摘要，请先为文献添加可提取文字的 PDF 或补充摘要。");
      const truncated = text.length > limit;
      if (truncated) {
        const remaining = limit - excerptGap.length;
        const head = Math.floor(remaining * 0.75);
        text = text.slice(0, head) + excerptGap + text.slice(-(remaining - head));
        warning += `${warning ? " " : ""}文本超过上限，本次仅使用开头与结尾摘录。`;
      }
      checkCancelled();
      metadata.abstract = mode === "abstract" ? "" : metadata.abstract.slice(0, 6000);
      return { text, label, warning, truncated, chars: text.length, paper: metadata };
    }
    async openPaper(row) {
      if (row.attachmentID) await this.Z.Reader.open(row.attachmentID);
      else await this.selectItem(row.id);
      this.mainWindow()?.focus();
    }
    async openPaperPage(row, source, page) {
      const target = source?.attachment;
      if (!target || !Number.isFinite(target.modified) || !Number.isSafeInteger(page) || page < 1
        || !Array.isArray(source.pages) || !source.pages.some(entry => entry?.page === page && typeof entry.text === "string" && entry.text.trim())) {
        throw new Error("这个引用没有可跳转的 PDF 页。");
      }
      const paper = await this.sourcePaper(row);
      const attachment = await this.Z.Items.getAsync(target.id);
      if (!attachment || attachment.deleted || attachment.key !== target.key || attachment.libraryID !== target.libraryID
        || attachment.libraryID !== paper.libraryID || (attachment.id !== paper.id && attachment.parentID !== paper.id)
        || attachment.attachmentContentType !== "application/pdf" || (await attachment.attachmentModificationTime) !== target.modified) {
        throw new Error("PDF 附件已变化或不可用，请重新读取原文后提问。");
      }
      const win = this.mainWindow();
      await this.Z.Reader.open(attachment.id, { pageIndex: page - 1 }, { window: win });
      win?.focus();
    }
    async openAnnotation(annotation) {
      await this.Z.Reader.open(annotation.attachmentID, { annotationID: annotation.key });
      this.mainWindow()?.focus();
    }
    async selectItem(id) {
      const win = this.mainWindow();
      if (!win) throw new Error("请先打开 Zotero 主窗口。");
      win.Zotero_Tabs?.select("zotero-pane");
      await win.ZoteroPane.selectItem(id);
      win.focus();
    }
  }
  root.PLMRepository = Repository;
  if (typeof module !== "undefined" && module.exports) module.exports = Repository;
})(globalThis);
